/** Gastos compartidos entre dos o más personas (grupos). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase/client";
import { check } from "@/lib/errors";
import { qk } from "@/lib/query";
import { runOrQueue } from "@/lib/offlineQueue";
import { useAuth } from "@/features/auth/AuthProvider";
import type { Currency, ExpenseGroup, GroupEntry, GroupEntryHistory, GroupInvite, GroupMember, Transaction } from "@/lib/supabase/types";

export interface GroupView extends ExpenseGroup {
  members: GroupMember[];
  /** Mi lugar en el grupo. */
  me: GroupMember;
  isOwner: boolean;
}

export function useGroups() {
  const myId = useAuth().session?.user.id;
  return useQuery({
    queryKey: qk.groups,
    enabled: Boolean(myId),
    queryFn: async () => {
      const [groups, members] = await Promise.all([
        supabase.from("expense_groups").select("*").order("created_at"),
        supabase.from("group_members").select("*").order("created_at"),
      ]);
      const all = check(members) as GroupMember[];
      return (check(groups) as ExpenseGroup[]).flatMap((g): GroupView[] => {
        const list = all.filter((m) => m.group_id === g.id);
        const me = list.find((m) => m.user_id === myId);
        return me ? [{ ...g, members: list, me, isOwner: g.owner_id === myId }] : [];
      });
    },
  });
}

export function useGroupEntries() {
  return useQuery({
    queryKey: qk.groupEntries,
    queryFn: async () =>
      (check(await supabase.from("group_entries").select("*").order("occurred_on")) as GroupEntry[]).map((e) => ({ ...e, amount: Number(e.amount) })),
  });
}

export type MyPart = Pick<Transaction, "id" | "amount" | "currency" | "occurred_on"> & { group_entry_id: string };

/** Mis gastos personales que vienen de gastos compartidos. */
export function useMyGroupParts() {
  return useQuery({
    queryKey: [...qk.tx, "group-parts"],
    queryFn: async () =>
      (check(await supabase.from("transactions").select("id, amount, currency, occurred_on, group_entry_id").not("group_entry_id", "is", null)) as MyPart[]).map((t) => ({
        ...t,
        amount: Number(t.amount),
      })),
  });
}

/** Gastos del grupo cuya parte mía falta, cambió o sobra en mis gastos personales. */
export function outdatedParts(entries: GroupEntry[], parts: MyPart[], myMemberId: string): number {
  const byEntry = new Map(parts.map((p) => [p.group_entry_id, p]));
  return entries.filter((e) => {
    const mine = e.type === "expense" && !e.deleted_at ? e.shares[myMemberId] ?? 0 : 0;
    const p = byEntry.get(e.id);
    if (!p) return mine > 0;
    return p.amount !== mine || p.currency !== e.currency || p.occurred_on !== e.occurred_on;
  }).length;
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: qk.groups });
    qc.invalidateQueries({ queryKey: qk.groupEntries });
    qc.invalidateQueries({ queryKey: qk.tx });
  };
}

export function useCreateGroup() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (g: { name: string; myName: string; others: string[] }) =>
      check(await supabase.rpc("create_group", { p_name: g.name, p_my_name: g.myName, p_others: g.others })) as string,
    onSuccess: invalidate,
  });
}

export interface GroupExpenseInput {
  group_id: string;
  amount: number;
  currency: Currency;
  occurred_on: string;
  concept: string;
  note: string | null;
  paid_by: string;
  shares: Record<string, number>;
}

/** Crea un gasto (con cola sin conexión). addMine: suma mi parte a mis gastos en el mismo paso. */
export function useCreateGroupExpense() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ addMine, category, ...e }: GroupExpenseInput & { addMine: boolean; category: string | null }) => {
      const id = crypto.randomUUID();
      return runOrQueue({
        id,
        kind: "rpc",
        fn: "create_group_expense",
        args: {
          p_group: e.group_id, p_amount: e.amount, p_currency: e.currency, p_date: e.occurred_on, p_concept: e.concept, p_note: e.note,
          p_paid_by: e.paid_by, p_shares: e.shares, p_client_uuid: id, p_add_mine: addMine, p_category: category,
        },
      });
    },
    onSuccess: invalidate,
  });
}

export function useCreateGroupPayment() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (p: Pick<GroupEntry, "group_id" | "amount" | "currency" | "occurred_on" | "concept" | "paid_by" | "paid_to">) => {
      const client_uuid = crypto.randomUUID();
      return runOrQueue({ id: client_uuid, kind: "insert", table: "group_entries", row: { ...p, type: "payment", client_uuid } });
    },
    onSuccess: invalidate,
  });
}

/** Edita, elimina o restaura. Si mi parte ya estaba en mis gastos, la pone al día. */
export function useUpdateGroupEntry() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ entry, patch, linked }: { entry: GroupEntry; patch: Partial<GroupEntry>; linked: boolean }) => {
      check(await supabase.from("group_entries").update(patch).eq("id", entry.id));
      if (linked) check(await supabase.rpc("sync_group_expenses", { p_group: entry.group_id, p_entry: entry.id }));
    },
    onSuccess: invalidate,
  });
}

export function useSyncGroupExpenses() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (a: { group: string; category: string | null }) =>
      check(await supabase.rpc("sync_group_expenses", { p_group: a.group, p_category: a.category })) as number,
    onSuccess: invalidate,
  });
}

export function useGroupHistory(entryId: string | undefined) {
  return useQuery({
    queryKey: ["group-history", entryId],
    enabled: Boolean(entryId),
    queryFn: async () =>
      check(await supabase.from("group_entry_history").select("*").eq("entry_id", entryId!).order("changed_at", { ascending: false })) as GroupEntryHistory[],
  });
}

export function useUpdateGroup() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...patch }: { id: string } & Partial<Pick<ExpenseGroup, "name" | "default_payer_id" | "is_active">>) =>
      check(await supabase.from("expense_groups").update(patch).eq("id", id)),
    onSuccess: invalidate,
  });
}

export function useSaveMember() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (m: { id?: string; group_id: string; name?: string; is_active?: boolean }) => {
      const { id, group_id, ...patch } = m;
      if (id) check(await supabase.from("group_members").update(patch).eq("id", id));
      else check(await supabase.from("group_members").insert({ group_id, name: m.name }));
    },
    onSuccess: invalidate,
  });
}

export function useGroupInvites(groupId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["group-invites", groupId],
    enabled,
    queryFn: async () =>
      check(
        await supabase.from("group_invites").select("id, group_id, member_id, email, expires_at").eq("group_id", groupId).is("accepted_at", null),
      ) as GroupInvite[],
  });
}

/** Devuelve el enlace para compartir (el token solo existe aquí). */
export function useCreateGroupInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { member: GroupMember; email: string }) => {
      const token = check(await supabase.rpc("create_group_invite", { p_member: a.member.id, p_email: a.email })) as string;
      return `${window.location.origin}/invitacion/${token}`;
    },
    onSuccess: (_d, a) => qc.invalidateQueries({ queryKey: ["group-invites", a.member.group_id] }),
  });
}
