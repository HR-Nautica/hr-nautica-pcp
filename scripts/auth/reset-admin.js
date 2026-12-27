import argon2 from "argon2";

import { closeDatabase, transaction } from "../../server/database.js";

// Nova senha temporária para um administrador que não consegue entrar (docs/operator-access.md). Só pelo servidor.
// A pessoa troca a senha ao entrar; os acessos abertos são encerrados. A senha nunca é gravada na auditoria.
const username = String(process.env.RESET_ADMIN_USERNAME || "").trim().toLowerCase();
const temporaryPassword = String(process.env.RESET_ADMIN_PASSWORD || "");
delete process.env.RESET_ADMIN_PASSWORD;

if (!/^[a-z0-9._-]{1,64}$/.test(username)) throw new Error("RESET_ADMIN_USERNAME inválido.");
if (temporaryPassword.length < 10) throw new Error("Defina RESET_ADMIN_PASSWORD, com ao menos 10 caracteres, somente no ambiente do processo.");

try {
  const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
  const found = await transaction(async (client) => {
    const user = (await client.query(
      `UPDATE public.auth_users SET password_hash=$2,must_change_password=true,failed_login_attempts=0,locked_until=NULL,updated_at=clock_timestamp()
        WHERE username=$1 AND role='admin' AND active=true RETURNING id`, [username, passwordHash])).rows[0];
    if (!user) return false;
    await client.query("UPDATE public.auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL", [user.id]);
    await client.query("INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,'ADMIN_RESET',1,'{}','servidor',clock_timestamp())", ["admin:" + username]);
    return true;
  });
  console.log(found ? `Senha temporária definida para ${username}. A troca é obrigatória no próximo acesso.` : `Administrador ${username} não encontrado; nada foi alterado.`);
  if (!found) process.exitCode = 1;
} finally {
  await closeDatabase();
}
