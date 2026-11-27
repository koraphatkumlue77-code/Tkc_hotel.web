/**
 * โครงสร้างไฟล์: api/scripts/setup-local.js
 * หน้าที่: ติดตั้งระบบบนเครื่องใหม่ให้พร้อมรันด้วยคำสั่งเดียว (npm run setup)
 * ลำดับการทำงาน:
 *   1. ตรวจเวอร์ชัน Node
 *   2. อ่านค่าเดิมจาก api/.env ถ้ามี ไม่มีให้ถามบัญชีผู้ดูแล MySQL
 *   3. ทดสอบการเชื่อมต่อ MySQL
 *   4. สร้างฐานข้อมูลถ้ายังไม่มี
 *   5. ลง schema.sql ถ้าตารางยังไม่ครบ
 *   6. ลง seed.sql ถ้ายังไม่มีข้อมูลประเภทห้อง
 *   7. ลง seed-employees.sql (รันซ้ำได้ ไม่สร้างบัญชีซ้ำ)
 *   8. สร้างบัญชี tkc_api สิทธิ์จำกัดสำหรับให้ API ใช้ ถ้าทำไม่ได้ใช้บัญชีผู้ดูแลแทน
 *   9. เขียน api/.env ถ้ายังไม่มี พร้อมสุ่ม AUTH_SECRET
 *  10. สรุปผลและแสดงบัญชีทดลองทั้ง 6 role
 *
 * ทุกขั้นตอนตรวจสถานะก่อนลงมือ รันซ้ำได้โดยไม่ลบข้อมูลที่มีอยู่
 */

import { createConnection } from "mysql2/promise";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const API_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPOSITORY_ROOT = path.resolve(API_ROOT, "..");
const ENV_PATH = path.join(API_ROOT, ".env");  // ถูกแทนด้วยไฟล์แยกในโหมดทดสอบ ดูด้านล่าง
const DATABASE_DIR = path.join(REPOSITORY_ROOT, "database");

// ชื่อฐานข้อมูลปกติคือ tkc_hotel_dev
// ตั้ง TKC_DB_NAME ได้เพื่อทดสอบการติดตั้งบนฐานข้อมูลชั่วคราว โดยไม่กระทบฐานข้อมูลที่ใช้งานจริง
const DB_NAME = process.env.TKC_DB_NAME?.trim() || "tkc_hotel_dev";
// โหมดทดสอบ: ติดตั้งลงฐานข้อมูลชั่วคราวเพื่อพิสูจน์ว่าเครื่องเปล่าติดตั้งได้
// รันครบทุกขั้นรวมถึงสร้างบัญชี MySQL และเขียนไฟล์ env แต่ใช้ชื่อแยก
// จึงไม่แตะฐานข้อมูล tkc_hotel_dev บัญชี tkc_api และไฟล์ api/.env ที่ใช้งานจริง
const TEST_MODE = DB_NAME !== "tkc_hotel_dev";
const EXPECTED_TABLE_COUNT = 19;

// โหมดทดสอบใช้บัญชีและไฟล์ env แยก เพื่อให้ทดสอบขั้น CREATE USER และการเขียน .env
// ได้ครบ โดยไม่แตะบัญชี tkc_api และไฟล์ api/.env ที่ใช้งานจริง
const API_DB_USER = TEST_MODE ? "tkc_api_setuptest" : "tkc_api";
const TARGET_ENV_PATH = TEST_MODE ? path.join(API_ROOT, ".env.setuptest") : ENV_PATH;

const DEMO_ACCOUNTS = [
  ["Super Admin", "superadmin@tkc-hotel.local", "TkcAdmin#2026!A7"],
  ["ฝ่ายต้อนรับ", "reception@tkc-hotel.local", "TkcReception#2026!R8"],
  ["ฝ่ายบัญชี", "accounting@tkc-hotel.local", "TkcAccounting#2026!C9"],
  ["แม่บ้าน", "housekeeping@tkc-hotel.local", "TkcHousekeeping#2026!H6"],
  ["ฝ่ายบริหาร", "management@tkc-hotel.local", "TkcManagement#2026!M5"]
];

function step(message) {
  console.log(`\n▸ ${message}`);
}

function ok(message) {
  console.log(`  ✓ ${message}`);
}

function skip(message) {
  console.log(`  • ${message}`);
}

function fail(message) {
  console.error(`\n✗ ${message}`);
}

/**
 * ถามคำถามหนึ่งข้อทาง Terminal
 * ใช้ readline.question ตรง ๆ ไม่แทรกแซงการวาดจอ เพื่อให้ข้อความคำถามแสดงถูกต้องเสมอ
 * ตัวอักษรที่พิมพ์จะแสดงบนจอ รวมถึงรหัสผ่าน หากไม่ต้องการให้แสดง
 * ให้ส่งค่าผ่านตัวแปรแวดล้อม MYSQL_USER และ MYSQL_PASSWORD แทนการตอบคำถาม
 */
function ask(question, fallback = "") {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim() || fallback);
    });
  });
}

function parseEnvFile(filePath) {
  const values = {};
  if (!existsSync(filePath)) return values;
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    values[trimmed.slice(0, separator).trim()] = trimmed.slice(separator + 1).trim();
  }
  return values;
}

function checkNodeVersion() {
  step("ตรวจเวอร์ชัน Node.js");
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 20) {
    throw new Error(`ต้องใช้ Node.js 20 ขึ้นไป เครื่องนี้เป็น ${process.versions.node} — ติดตั้งใหม่จาก https://nodejs.org แล้วรันคำสั่งนี้อีกครั้ง`);
  }
  ok(`Node.js ${process.versions.node}`);
}

function readSqlFile(fileName) {
  const filePath = path.join(DATABASE_DIR, fileName);
  if (!existsSync(filePath)) {
    throw new Error(`ไม่พบไฟล์ ${path.relative(REPOSITORY_ROOT, filePath)} — ดาวน์โหลด repository ให้ครบก่อน`);
  }
  const sql = readFileSync(filePath, "utf8");
  if (DB_NAME === "tkc_hotel_dev") return sql;
  // รองรับการทดสอบบนฐานข้อมูลชื่ออื่น: เปลี่ยน USE tkc_hotel_dev ในไฟล์ให้ตรงกับฐานข้อมูลเป้าหมาย
  return sql.replace(/USE\s+`?tkc_hotel_dev`?\s*;/gi, `USE \`${DB_NAME}\`;`);
}

async function collectAdminCredentials(existingEnv) {
  step("ค่าเชื่อมต่อ MySQL");
  const host = existingEnv.DB_HOST || "127.0.0.1";
  const port = Number(existingEnv.DB_PORT || 3306);

  const envUser = process.env.MYSQL_USER?.trim();
  const envPassword = process.env.MYSQL_PASSWORD;

  if (envUser && envPassword !== undefined) {
    ok(`ใช้บัญชี ${envUser} จากตัวแปรแวดล้อม MYSQL_USER และ MYSQL_PASSWORD`);
    return { host, port, user: envUser, password: envPassword };
  }

  console.log("  ต้องใช้บัญชีผู้ดูแล MySQL เพื่อสร้างฐานข้อมูล ใช้แค่ขั้นตอนติดตั้งนี้เท่านั้น");
  console.log("  มี 2 คำถาม ตอบแล้วกด Enter ทีละข้อ (รหัสผ่านจะแสดงบนจอ)");
  console.log("  ถ้าไม่ต้องการให้รหัสแสดง ให้กด Ctrl+C แล้วตั้งค่าแบบนี้แทน:");
  if (process.platform === "win32") {
    console.log("    Command Prompt:  set MYSQL_USER=root");
    console.log("                     set MYSQL_PASSWORD=รหัสของคุณ");
    console.log("                     npm run setup");
    console.log("    PowerShell:      $env:MYSQL_USER=\"root\"");
    console.log("                     $env:MYSQL_PASSWORD=\"รหัสของคุณ\"");
    console.log("                     npm run setup");
  } else {
    console.log("    MYSQL_USER=root MYSQL_PASSWORD=รหัสของคุณ npm run setup");
  }

  const user = await ask("\n  [1/2] ชื่อผู้ใช้ MySQL (กด Enter = root): ", "root");
  const password = await ask(`  [2/2] รหัสผ่านของ "${user}": `);

  return { host, port, user, password };
}

async function connect(credentials, database) {
  return createConnection({
    host: credentials.host,
    port: credentials.port,
    user: credentials.user,
    password: credentials.password,
    database,
    multipleStatements: true
  });
}

async function ensureDatabase(credentials) {
  step(`ตรวจและสร้างฐานข้อมูล ${DB_NAME}`);
  const connection = await connect(credentials);
  try {
    const [rows] = await connection.query(
      "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
      [DB_NAME]
    );
    if (rows.length > 0) {
      skip(`มี ${DB_NAME} อยู่แล้ว ไม่สร้างซ้ำ`);
    } else {
      await connection.query(
        `CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
      );
      ok(`สร้าง ${DB_NAME} แล้ว`);
    }
  } finally {
    await connection.end();
  }
}

async function countRows(connection, sql) {
  const [rows] = await connection.query(sql);
  return Number(rows[0]?.total ?? 0);
}

async function ensureSchemaAndData(credentials) {
  const connection = await connect(credentials, DB_NAME);
  try {
    step("ตรวจและลงโครงสร้างตาราง (schema.sql)");
    const tableCount = await countRows(
      connection,
      `SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${DB_NAME}' AND TABLE_TYPE = 'BASE TABLE'`
    );
    if (tableCount >= EXPECTED_TABLE_COUNT) {
      skip(`มีตารางครบ ${tableCount} ตาราง ไม่ลงซ้ำ`);
    } else {
      if (tableCount > 0) {
        throw new Error(
          `ฐานข้อมูล ${DB_NAME} มีตารางอยู่ ${tableCount} ตาราง ซึ่งไม่ครบ ${EXPECTED_TABLE_COUNT} ตาราง\n` +
          `  สคริปต์หยุดไว้เพื่อไม่ให้ทับข้อมูลเดิม — ถ้าฐานข้อมูลนี้ไม่มีข้อมูลสำคัญ ให้ลบแล้วรันใหม่:\n` +
          `  DROP DATABASE ${DB_NAME};`
        );
      }
      await connection.query(readSqlFile("schema.sql"));
      const created = await countRows(
        connection,
        `SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${DB_NAME}' AND TABLE_TYPE = 'BASE TABLE'`
      );
      ok(`ลงโครงสร้างแล้ว ${created} ตาราง`);
    }

    step("ตรวจและลงข้อมูลตั้งต้น ห้องพักและบริการ (seed.sql)");
    const roomTypes = await countRows(connection, "SELECT COUNT(*) AS total FROM RoomType");
    if (roomTypes > 0) {
      const rooms = await countRows(connection, "SELECT COUNT(*) AS total FROM Room");
      skip(`มีข้อมูลอยู่แล้ว: ${roomTypes} ประเภทห้อง, ${rooms} ห้อง ไม่ลงซ้ำ`);
    } else {
      await connection.query(readSqlFile("seed.sql"));
      const rooms = await countRows(connection, "SELECT COUNT(*) AS total FROM Room");
      const services = await countRows(connection, "SELECT COUNT(*) AS total FROM Service");
      ok(`ลงข้อมูลแล้ว: 4 ประเภทห้อง, ${rooms} ห้อง, ${services} บริการ`);
    }

    step("ตรวจและลงบัญชีพนักงาน 5 role (seed-employees.sql)");
    await connection.query(readSqlFile("seed-employees.sql"));
    const employees = await countRows(connection, "SELECT COUNT(*) AS total FROM Employee WHERE active = 1");
    ok(`บัญชีพนักงานพร้อมใช้ ${employees} บัญชี`);
  } finally {
    await connection.end();
  }
}

async function ensureApiDatabaseUser(credentials) {
  step(`ตรวจและสร้างบัญชี MySQL สิทธิ์จำกัดสำหรับ API (${API_DB_USER})`);
  const connection = await connect(credentials);
  const password = randomBytes(18).toString("base64url");
  try {
    await connection.query(
      `CREATE USER IF NOT EXISTS '${API_DB_USER}'@'${credentials.host}' IDENTIFIED BY ?`,
      [password]
    );
    await connection.query(
      `ALTER USER '${API_DB_USER}'@'${credentials.host}' IDENTIFIED BY ?`,
      [password]
    );
    await connection.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON \`${DB_NAME}\`.* TO '${API_DB_USER}'@'${credentials.host}'`
    );
    await connection.query("FLUSH PRIVILEGES");
    ok(`${API_DB_USER} พร้อมใช้ สิทธิ์เฉพาะอ่าน/เขียนข้อมูล ไม่มีสิทธิ์แก้โครงสร้าง`);
    return { user: API_DB_USER, password };
  } catch (error) {
    skip(`สร้าง ${API_DB_USER} ไม่ได้ (${error.code || error.message}) — จะให้ API ใช้บัญชี ${credentials.user} แทน`);
    return { user: credentials.user, password: credentials.password };
  } finally {
    await connection.end();
  }
}

function ensureEnvFile(credentials, apiUser) {
  const label = path.basename(TARGET_ENV_PATH);
  step(`ตรวจและสร้างไฟล์ api/${label}`);
  if (existsSync(TARGET_ENV_PATH)) {
    skip(`มี api/${label} อยู่แล้ว ไม่เขียนทับ`);
    return;
  }
  const content = [
    "PORT=3000",
    `AUTH_SECRET=${randomBytes(32).toString("hex")}`,
    "AUTH_TOKEN_TTL_SECONDS=3600",
    "AUTH_COOKIE_SECURE=false",
    `DB_HOST=${credentials.host}`,
    `DB_PORT=${credentials.port}`,
    `DB_USER=${apiUser.user}`,
    `DB_PASSWORD=${apiUser.password}`,
    `DB_NAME=${DB_NAME}`,
    "DB_CONNECTION_LIMIT=10",
    ""
  ].join("\n");
  writeFileSync(TARGET_ENV_PATH, content, { mode: 0o600 });
  ok(`สร้าง api/${label} แล้ว พร้อม AUTH_SECRET แบบสุ่ม (ไฟล์นี้ไม่ขึ้น Git)`);
}

async function verifyApiConnection(apiUser, credentials) {
  step("ทดสอบว่า API เชื่อมต่อฐานข้อมูลได้");
  const connection = await connect({ ...credentials, ...apiUser }, DB_NAME);
  try {
    const rooms = await countRows(connection, "SELECT COUNT(*) AS total FROM Room");
    const employees = await countRows(connection, "SELECT COUNT(*) AS total FROM Employee");
    ok(`อ่านข้อมูลได้: ${rooms} ห้อง, ${employees} บัญชีพนักงาน`);
  } finally {
    await connection.end();
  }
}

function printSummary() {
  console.log("\n" + "=".repeat(68));
  console.log("ติดตั้งเสร็จแล้ว เริ่มใช้งานด้วย 2 ขั้นตอนนี้");
  console.log("=".repeat(68));
  console.log("\n  1) รันเว็บไซต์:   npm start");
  console.log("  2) เปิดเบราว์เซอร์: http://localhost:3000/");
  console.log("\nบัญชีทดลองสำหรับเข้าระบบ");
  console.log("-".repeat(68));
  for (const [role, email, password] of DEMO_ACCOUNTS) {
    console.log(`  ${role.padEnd(14)} ${email.padEnd(32)} ${password}`);
  }
  console.log(`  ${"ลูกค้า".padEnd(14)} สมัครสมาชิกใหม่เองได้จากหน้าเว็บ`);
  console.log("-".repeat(68));
  console.log("\nบัญชีชุดนี้สำหรับเครื่อง local และการสาธิตเท่านั้น\n");

  if (TEST_MODE) {
    console.log("=".repeat(68));
    console.log("นี่คือการทดสอบ ไม่ใช่การติดตั้งใช้งานจริง เก็บกวาดด้วยคำสั่งเหล่านี้");
    console.log("=".repeat(68));
    console.log(`\n  ใน MySQL:  DROP DATABASE \`${DB_NAME}\`;`);
    console.log(`             DROP USER '${API_DB_USER}'@'${process.env.DB_HOST || "127.0.0.1"}';`);
    console.log(`\n  ใน Terminal: rm api/${path.basename(TARGET_ENV_PATH)}`);
    console.log("\n  ไฟล์ api/.env และฐานข้อมูล tkc_hotel_dev ที่ใช้งานจริงไม่ถูกแตะ\n");
  }
}

async function checkAlreadyReady(existingEnv) {
  if (TEST_MODE) {
    skip(`โหมดทดสอบ: จะติดตั้งลงฐานข้อมูล ${DB_NAME} และไม่แก้ api/.env`);
    return false;
  }
  if (!existingEnv.DB_USER || !existingEnv.DB_PASSWORD) return false;

  step("ตรวจว่าเครื่องนี้ติดตั้งไว้แล้วหรือยัง");
  const credentials = {
    host: existingEnv.DB_HOST || "127.0.0.1",
    port: Number(existingEnv.DB_PORT || 3306),
    user: existingEnv.DB_USER,
    password: existingEnv.DB_PASSWORD
  };
  const database = existingEnv.DB_NAME || DB_NAME;

  let connection;
  try {
    connection = await connect(credentials, database);
  } catch {
    skip("มี api/.env แต่ยังเชื่อมต่อฐานข้อมูลไม่ได้ จะติดตั้งต่อ");
    return false;
  }

  try {
    const tables = await countRows(
      connection,
      `SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${database}' AND TABLE_TYPE = 'BASE TABLE'`
    );
    if (tables < EXPECTED_TABLE_COUNT) {
      skip(`ฐานข้อมูลมี ${tables} ตาราง ยังไม่ครบ ${EXPECTED_TABLE_COUNT} จะติดตั้งต่อ`);
      return false;
    }

    const rooms = await countRows(connection, "SELECT COUNT(*) AS total FROM Room");
    if (rooms === 0) {
      skip("ยังไม่มีข้อมูลห้องพัก จะติดตั้งต่อ");
      return false;
    }

    const employees = await countRows(connection, "SELECT COUNT(*) AS total FROM Employee WHERE active = 1");
    if (employees === 0) {
      step("ลงบัญชีพนักงาน 5 role (seed-employees.sql)");
      await connection.query(readSqlFile("seed-employees.sql"));
      const seeded = await countRows(connection, "SELECT COUNT(*) AS total FROM Employee WHERE active = 1");
      ok(`บัญชีพนักงานพร้อมใช้ ${seeded} บัญชี`);
    } else {
      ok(`ติดตั้งไว้ครบแล้ว: ${tables} ตาราง, ${rooms} ห้อง, ${employees} บัญชีพนักงาน`);
    }

    skip("ไม่แก้ api/.env และไม่แตะบัญชี MySQL ที่ใช้อยู่");
    return true;
  } finally {
    await connection.end();
  }
}

async function main() {
  console.log("\nTKC Hotel — ติดตั้งระบบบนเครื่องนี้");
  console.log("สคริปต์นี้ตรวจสถานะก่อนทุกขั้น รันซ้ำได้โดยไม่ลบข้อมูลที่มีอยู่");

  checkNodeVersion();

  const existingEnv = parseEnvFile(ENV_PATH);
  if (await checkAlreadyReady(existingEnv)) {
    printSummary();
    return;
  }

  const credentials = await collectAdminCredentials(existingEnv);

  step("ทดสอบการเชื่อมต่อ MySQL");
  try {
    const connection = await connect(credentials);
    const [rows] = await connection.query("SELECT VERSION() AS version");
    await connection.end();
    ok(`เชื่อมต่อได้ MySQL ${rows[0].version}`);
  } catch (error) {
    if (error.code === "ER_ACCESS_DENIED_ERROR") {
      throw new Error(`MySQL ปฏิเสธบัญชี ${credentials.user} — ตรวจชื่อผู้ใช้และรหัสผ่านแล้วรันใหม่`);
    }
    if (error.code === "ECONNREFUSED") {
      const hint = process.platform === "win32"
        ? ' เปิด Command Prompt แบบ Run as administrator แล้วสั่ง "net start MySQL80"'
        : " เปิด MySQL Server ก่อนแล้วรันใหม่";
      throw new Error(`ติดต่อ MySQL ที่ ${credentials.host}:${credentials.port} ไม่ได้ —${hint}`);
    }
    throw error;
  }

  await ensureDatabase(credentials);
  await ensureSchemaAndData(credentials);

  const envExists = existsSync(ENV_PATH);
  let apiUser;

  if (TEST_MODE) {
    // ทดสอบครบทั้งขั้นสร้างบัญชีและขั้นเขียนไฟล์ env โดยใช้ชื่อแยกจากของจริง
    apiUser = await ensureApiDatabaseUser(credentials);
    ensureEnvFile(credentials, apiUser);
  } else if (envExists) {
    apiUser = {
      user: existingEnv.DB_USER || credentials.user,
      password: existingEnv.DB_PASSWORD || credentials.password
    };
    step("ตรวจไฟล์ api/.env");
    skip("มี api/.env อยู่แล้ว ไม่เขียนทับ และไม่เปลี่ยนรหัสบัญชี MySQL ที่ใช้อยู่");
  } else {
    apiUser = await ensureApiDatabaseUser(credentials);
    ensureEnvFile(credentials, apiUser);
  }

  await verifyApiConnection(apiUser, credentials);
  printSummary();
}

main().catch((error) => {
  fail(error.message);
  process.exitCode = 1;
});
