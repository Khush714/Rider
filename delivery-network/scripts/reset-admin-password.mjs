import { randomBytes, scryptSync } from "node:crypto";
import { createInterface } from "node:readline";
import { Pool } from "pg";

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY || typeof input.setRawMode !== "function") {
      reject(new Error("Run this command from an interactive terminal."));
      return;
    }

    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    let value = "";
    const onData = (chunk) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") {
          finish(new Error("Cancelled."));
          return;
        }
        if (char === "\r" || char === "\n") {
          finish(null);
          return;
        }
        if (char === "\u007f" || char === "\b") value = Array.from(value).slice(0, -1).join("");
        else if (char >= " ") value += char;
      }
    };

    function finish(error) {
      input.off("data", onData);
      input.setRawMode(false);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    }

    input.on("data", onData);
  });
}

function passwordHash(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Usage: node scripts/reset-admin-password.mjs <admin-email>");
  }

  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error("DATABASE_URL is not set.");
  const parsedUrl = new URL(rawUrl);
  if (!["postgres:", "postgresql:"].includes(parsedUrl.protocol)) throw new Error("DATABASE_URL is not PostgreSQL.");
  console.log(`Database target: ${parsedUrl.hostname}${parsedUrl.port ? `:${parsedUrl.port}` : ""}/${parsedUrl.pathname.slice(1)}`);
  console.log(`This will reset ${email}'s password and revoke their existing admin sessions.`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const confirmation = await new Promise((resolve) => rl.question("Type RESET to continue: ", resolve));
  rl.close();
  if (confirmation !== "RESET") throw new Error("Reset cancelled.");

  const password = await readHidden("New password (minimum 14 characters): ");
  const confirmationPassword = await readHidden("Confirm new password: ");
  if (password.length < 14) throw new Error("Password must be at least 14 characters.");
  if (password !== confirmationPassword) throw new Error("Passwords do not match.");

  const needsSsl =
    /[?&]sslmode=(require|verify-ca|verify-full|no-verify)/i.test(rawUrl) ||
    rawUrl.includes("supabase.co") ||
    rawUrl.includes("pooler.supabase.com");
  const connectionString = needsSsl
    ? rawUrl.replace(/([?&])sslmode=[^&]+(&?)/i, (_match, prefix, suffix) => (suffix ? prefix : "")).replace(/[?&]$/, "")
    : rawUrl;
  const pool = new Pool({
    connectionString,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    max: 1,
  });
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    const result = await client.query(
      "SELECT id, active FROM admin_users WHERE lower(email) = $1 FOR UPDATE",
      [email],
    );
    if (result.rowCount !== 1) throw new Error("No matching admin account found; no changes made.");
    if (!result.rows[0].active) throw new Error("Admin account is inactive; no changes made.");

    await client.query(
      "UPDATE admin_users SET password_hash = $1, failed_logins = 0, locked_until = NULL WHERE id = $2",
      [passwordHash(password), result.rows[0].id],
    );
    await client.query("DELETE FROM admin_sessions WHERE admin_id = $1", [result.rows[0].id]);
    await client.query("COMMIT");
    inTransaction = false;
    console.log(`Password reset complete for ${email}.`);
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Admin password reset failed.");
  process.exitCode = 1;
});
