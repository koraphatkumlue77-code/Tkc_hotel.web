/**
 * โครงสร้างไฟล์: api/db.js
 * หน้าที่: สร้าง MySQL connection pool และตรวจสุขภาพฐานข้อมูล
 * ลำดับการทำงาน: ตรวจ environment → สร้าง pool → ping/query เพื่อยืนยันการเชื่อมต่อ
 */

// การเชื่อมต่อ MySQL ตั้งค่า DB_HOST/DB_USER/DB_PASSWORD/DB_NAME จาก api/.env ที่ createDatabasePool อ่าน
import mysql from "mysql2/promise";
import { parseIntegerSetting } from "./config.js";

const REQUIRED_DATABASE_VARIABLES = [
  "DB_HOST",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME"
];

export function createDatabasePool(env = process.env) {
  const missingVariables = REQUIRED_DATABASE_VARIABLES.filter(
    (name) => !env[name]?.trim()
  );

  if (missingVariables.length > 0) {
    throw new Error(
      `Missing required database configuration: ${missingVariables.join(", ")}`
    );
  }

  const port = parseIntegerSetting(env.DB_PORT || "3306", "DB_PORT", 1, 65535);
  const connectionLimit = parseIntegerSetting(
    env.DB_CONNECTION_LIMIT || "10",
    "DB_CONNECTION_LIMIT",
    1,
    1000
  );

  return mysql.createPool({
    host: env.DB_HOST,
    port,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    waitForConnections: true,
    connectionLimit,
    queueLimit: 0,
    enableKeepAlive: true
  });
}

export async function checkDatabase(pool) {
  await pool.query("SELECT 1 AS ok");
}

/**
 * ตัวช่วย transaction กลาง ทุก repository ใช้ตัวนี้แทนการเขียน begin/commit/rollback เอง
 * - work ทำงานจนจบหรือ return กลางทาง → commit ให้
 * - work โยน error (เช่น ApiError) → rollback ทั้งหมด แล้วส่ง error เดิมต่อ
 * - คืน connection ให้ pool เสมอ ไม่ว่าสำเร็จหรือไม่
 * ข้อควรระวัง: ใน work ต้องยิง query ผ่าน connection ที่ได้รับ ห้ามใช้ this.pool
 * เพราะจะเป็นคนละ connection ทำให้ query นั้นไม่ถูก rollback ไปด้วย
 */
export async function inTransaction(pool, work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
