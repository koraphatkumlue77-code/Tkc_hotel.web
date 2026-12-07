/**
 * โครงสร้างไฟล์: api/scripts/check-cloud-db.js
 * หน้าที่: ทดสอบว่าต่อฐานข้อมูลบนคลาวด์ได้ไหม และต้องใช้ TLS หรือเปล่า
 * ลำดับการทำงาน: รับ connection string แบบไม่โชว์ → ตรวจรูปแบบ → ลองต่อธรรมดาและแบบ TLS → สรุปผล
 *
 * วิธีใช้: node scripts/check-cloud-db.js
 * แล้ววาง connection string จากแท็บ "Connection string" ของ Layerbase
 */

import mysql from "mysql2/promise";
import readline from "node:readline";

const raw = await askHidden("วาง connection string แล้วกด Enter (จะไม่ขึ้นบนจอ): ");
console.log("");

const uri = raw.trim();
if (!uri) { console.error("ไม่ได้ใส่อะไรมา"); process.exit(1); }

let parsed;
try {
  parsed = new URL(uri);
} catch {
  console.error("อ่านไม่ออก ต้องขึ้นต้นด้วย mysql:// เช่น mysql://root:xxxx@host:10073/tkc_hotel");
  process.exit(1);
}

const password = decodeURIComponent(parsed.password);
const base = {
  host: parsed.hostname,
  port: Number(parsed.port || 3306),
  user: decodeURIComponent(parsed.username),
  password,
  database: parsed.pathname.replace(/^\//, ""),
  connectTimeout: 20000
};

console.log("อ่านค่าได้ดังนี้ (ไม่โชว์รหัสผ่าน):");
console.log(`  host     = ${base.host}`);
console.log(`  port     = ${base.port}`);
console.log(`  user     = ${base.user}`);
console.log(`  database = ${base.database}`);
console.log(`  รหัสผ่านยาว ${password.length} ตัวอักษร${/^\s|\s$/.test(password) ? "  ** มีช่องว่างหัวหรือท้าย **" : ""}`);
console.log("");

const plain = await attempt("ต่อแบบธรรมดา (ไม่เข้ารหัส)", base);
const secure = await attempt("ต่อแบบ TLS (เข้ารหัส)", { ...base, ssl: { rejectUnauthorized: false } });

console.log("\n=============== สรุป ===============");
if (plain.ok) console.log("ต่อได้โดยไม่ต้องตั้งค่า TLS  →  ไม่ต้องแก้โค้ดเพิ่ม");
else if (secure.ok) console.log("ต้องใช้ TLS เท่านั้น  →  ต้องเพิ่มตัวเลือก SSL ในโค้ด");
else console.log("ต่อไม่ได้ทั้งสองแบบ  →  ส่งข้อความ error ข้างบนให้ผู้ช่วยดู");

async function attempt(label, config) {
  process.stdout.write(`${label} ... `);
  let connection;
  try {
    connection = await mysql.createConnection(config);
    const [rows] = await connection.query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?", [config.database]);
    console.log(`สำเร็จ (เห็น ${rows[0].n} ตาราง)`);
    return { ok: true };
  } catch (error) {
    console.log(`ไม่สำเร็จ — ${error.code || ""} ${error.message}`);
    return { ok: false };
  } finally {
    if (connection) await connection.end().catch(() => {});
  }
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const hide = () => process.stdout.write("\u001b[2K\u001b[200D" + prompt);
    const onData = (char) => {
      if (["\n", "\r", "\u0004"].includes(String(char))) process.stdin.removeListener("data", onData);
      else hide();
    };
    process.stdout.write(prompt);
    process.stdin.on("data", onData);
    rl.question("", (answer) => { rl.close(); resolve(answer); });
  });
}
