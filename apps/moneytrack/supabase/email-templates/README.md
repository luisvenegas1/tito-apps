# Correos de Money Track

Copia de referencia: en producción los correos viven en el panel de Supabase, no en las migraciones.

En Supabase → proyecto **MoneyTrack** (`akztimahpisflsfxbcnn`) → **Authentication → Emails**, abre cada
plantilla, cambia el asunto, pega el HTML completo y guarda.

| Archivo | Plantilla en Supabase | Asunto |
|---|---|---|
| `confirm-signup.html` | Confirm signup | Confirma tu correo en Money Track |
| `reset-password.html` | Reset password | Cambia tu contraseña de Money Track |
| `password-changed.html` | Security → Password changed (activar la notificación) | Tu contraseña de Money Track cambió |

- En local los usa `supabase/config.toml`; se ven en http://127.0.0.1:55424.
- Tildes como entidades HTML y estilos en línea con tablas: Outlook y Gmail lo necesitan.
- No agregar comentarios HTML con variables `{{ }}`: Supabase también las procesa.
- El ícono se carga de `https://moneytrack.tito-apps.com/icon-192.png`.
- El envío usa SMTP propio (Resend). El correo incluido de Supabase solo permite 2 por hora y solo a
  miembros del equipo.
