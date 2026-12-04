import pg from "pg";

const admin = new pg.Client({
  connectionString: "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
});
await admin.connect();
try {
  await admin.query("CREATE DATABASE app_test");
  console.log("Created app_test");
} catch (error) {
  if (error?.code === "42P04") console.log("app_test already exists");
  else throw error;
} finally {
  await admin.end();
}
