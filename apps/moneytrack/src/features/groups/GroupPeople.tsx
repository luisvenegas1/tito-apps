import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Input, Modal, Select, useToast } from "@titoapps/ui";
import { copyToClipboard } from "@titoapps/utils";
import { errorMessage } from "@/lib/errors";
import { formatDay } from "@/lib/dates";
import { useCreateGroupInvite, useGroupInvites, useSaveMember, useUpdateGroup, type GroupView } from "@/features/data/groups";
import type { GroupMember } from "@/lib/supabase/types";

/** Personas del grupo: invitar, agregar, quitar y (solo el dueño) ajustes. */
export function GroupPeople({ group: g, canRemove, onClose }: { group: GroupView; canRemove: (memberId: string) => boolean; onClose: () => void }) {
  const { data: invites = [] } = useGroupInvites(g.id, g.isOwner);
  const saveMember = useSaveMember();
  const update = useUpdateGroup();
  const invite = useCreateGroupInvite();
  const toast = useToast();
  const navigate = useNavigate();
  const [inviting, setInviting] = useState<GroupMember | null>(null);
  const [email, setEmail] = useState("");
  const [link, setLink] = useState<{ url: string; name: string; email: string } | null>(null);
  const [newName, setNewName] = useState("");
  const [name, setName] = useState(g.name);
  const members = g.members.filter((m) => m.is_active);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.show(ok, "success");
      return true;
    } catch (e) {
      toast.show(errorMessage(e), "danger");
      return false;
    }
  };

  async function sendInvite(e: FormEvent) {
    e.preventDefault();
    if (!inviting) return;
    try {
      const url = await invite.mutateAsync({ member: inviting, email });
      setLink({ url, name: inviting.name, email });
      setInviting(null);
      setEmail("");
    } catch (err) {
      toast.show(errorMessage(err), "danger");
    }
  }

  const message = link ? `Hola ${link.name}, te invito a llevar juntos los gastos de "${g.name}" en Money Track. Entra con tu correo ${link.email}: ${link.url}` : "";

  return (
    <Modal open onClose={onClose} className="max-h-[92vh] overflow-y-auto">
      <h2 className="text-lg font-bold">Personas</h2>
      <ul className="mt-2 divide-y divide-border">
        {members.map((m) => {
          const pending = invites.find((i) => i.member_id === m.id);
          return (
            <li key={m.id} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <span>
                  <span className="block font-semibold">{m.name}{m.id === g.me.id && " (tú)"}</span>
                  <span className="text-xs text-muted">
                    {m.user_id ? "Ya está en el grupo" : pending ? `Invitación para ${pending.email}, vence el ${formatDay(pending.expires_at.slice(0, 10))}` : "Todavía sin invitar"}
                  </span>
                </span>
                {g.isOwner && m.id !== g.me.id && (
                  <span className="flex shrink-0 gap-2">
                    {!m.user_id && <Button size="sm" variant="outline" onClick={() => { setInviting(m); setLink(null); setEmail(pending?.email ?? ""); }}>{pending ? "Reenviar" : "Invitar"}</Button>}
                    {members.length > 2 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          canRemove(m.id)
                            ? run(() => saveMember.mutateAsync({ id: m.id, group_id: g.id, is_active: false }), `${m.name} ya no está en el grupo`)
                            : toast.show(`Primero salden la cuenta con ${m.name}`, "danger")
                        }
                      >
                        Quitar
                      </Button>
                    )}
                  </span>
                )}
              </div>
              {inviting?.id === m.id && (
                <form onSubmit={sendInvite} className="mt-3">
                  <p className="text-sm text-muted">Si {m.name} ya usa Money Track, pon el correo de su usuario. Verá solo este grupo, no el resto de tus finanzas.</p>
                  <div className="mt-2 flex gap-2">
                    <Input type="email" placeholder="Su correo" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Correo" />
                    <Button type="submit" disabled={invite.isPending}>Crear enlace</Button>
                  </div>
                </form>
              )}
            </li>
          );
        })}
      </ul>

      {link && (
        <div className="notice mt-2 rounded-2xl p-3 text-sm">
          <p className="font-semibold">Enlace para {link.name}</p>
          <p>Vence en 14 días y solo sirve con {link.email}.</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <a className="rounded-token bg-primary py-2.5 text-center font-semibold text-primary-contrast" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">
              WhatsApp
            </a>
            <Button variant="outline" onClick={async () => { await copyToClipboard(link.url); toast.show("Enlace copiado", "success"); }}>Copiar enlace</Button>
          </div>
        </div>
      )}

      {g.isOwner && (
        <>
          <form
            className="mt-3 flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run(() => saveMember.mutateAsync({ group_id: g.id, name: newName.trim() }), `${newName.trim()} está en el grupo`)) setNewName("");
            }}
          >
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Agregar a otra persona" required aria-label="Nombre de la persona" />
            <Button type="submit" variant="outline">Agregar</Button>
          </form>
          <p className="mt-1 text-xs text-muted">Quien se agrega no entra en los gastos ya anotados.</p>

          <h3 className="section-title">Ajustes del grupo</h3>
          <div className="space-y-3">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => update.mutateAsync({ id: g.id, name: name.trim() }), "Nombre guardado");
              }}
            >
              <Input value={name} onChange={(e) => setName(e.target.value)} required aria-label="Nombre del grupo" />
              <Button type="submit" variant="outline">Guardar</Button>
            </form>
            <label className="block">
              <span className="label">Quién paga normalmente (por ejemplo, el dueño de la tarjeta)</span>
              <Select value={g.default_payer_id ?? ""} onChange={(e) => run(() => update.mutateAsync({ id: g.id, default_payer_id: e.target.value }), "Guardado")}>
                {members.map((m) => <option key={m.id} value={m.id}>{m.id === g.me.id ? "Yo" : m.name}</option>)}
              </Select>
            </label>
            <Button
              variant="outline"
              fullWidth
              onClick={async () => {
                if (await run(() => update.mutateAsync({ id: g.id, is_active: !g.is_active }), g.is_active ? "Grupo archivado" : "Grupo reactivado")) {
                  onClose();
                  if (g.is_active) navigate("/cuentas");
                }
              }}
            >
              {g.is_active ? "Archivar grupo" : "Reactivar grupo"}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
