/**
 * โครงสร้างไฟล์: api/test/db.test.js
 * หน้าที่: Unit/contract test สำหรับพฤติกรรมของระบบ
 * ลำดับการทำงาน: เตรียมข้อมูลจำลอง → เรียกส่วนที่ทดสอบ → assert ผลลัพธ์และกรณีผิดพลาด
 */

import assert from "node:assert/strict";
import test from "node:test";

import { checkDatabase, createDatabasePool, inTransaction } from "../db.js";
import { bangkokDate, normalizeTime } from "../time.js";

test("createDatabasePool rejects missing database configuration", () => {
  assert.throws(
    () => createDatabasePool({}),
    /Missing required database configuration: DB_HOST, DB_USER, DB_PASSWORD, DB_NAME/
  );
});

test("createDatabasePool rejects invalid numeric connection settings", () => {
  const env = {
    DB_HOST: "127.0.0.1",
    DB_USER: "test",
    DB_PASSWORD: "test",
    DB_NAME: "tkc_hotel_test"
  };

  assert.throws(() => createDatabasePool({ ...env, DB_PORT: "nope" }), /DB_PORT/);
  assert.throws(() => createDatabasePool({ ...env, DB_PORT: "70000" }), /DB_PORT/);
  assert.throws(
    () => createDatabasePool({ ...env, DB_CONNECTION_LIMIT: "0" }),
    /DB_CONNECTION_LIMIT/
  );
});

test("checkDatabase performs a read-only connectivity query", async () => {
  let receivedSql;
  const pool = {
    async query(sql) {
      receivedSql = sql;
      return [[{ ok: 1 }], []];
    }
  };

  await checkDatabase(pool);

  assert.equal(receivedSql, "SELECT 1 AS ok");
});

// pool ปลอมที่จดลำดับคำสั่งไว้ ใช้ตรวจ inTransaction โดยไม่ต้องต่อ MySQL จริง
function recordingPool(calls) {
  const step = (name) => async () => { calls.push(name); };
  return {
    getConnection: async () => ({
      beginTransaction: step("begin"),
      commit: step("commit"),
      rollback: step("rollback"),
      release: () => calls.push("release")
    })
  };
}

test("inTransaction commits, returns the result, and releases the connection", async () => {
  const calls = [];
  assert.equal(await inTransaction(recordingPool(calls), async () => "done"), "done");
  assert.deepEqual(calls, ["begin", "commit", "release"]);
});

test("inTransaction rolls back, releases, and rethrows the original error", async () => {
  const calls = [];
  const failure = new Error("boom");
  await assert.rejects(inTransaction(recordingPool(calls), async () => { throw failure; }), (error) => error === failure);
  assert.deepEqual(calls, ["begin", "rollback", "release"]);
});

test("bangkokDate uses Thai time and normalizeTime fills in seconds", () => {
  assert.equal(bangkokDate(new Date("2026-12-30T16:59:59Z")), "2026-12-30");
  assert.equal(bangkokDate(new Date("2026-12-30T17:00:00Z")), "2026-12-31");
  assert.equal(normalizeTime("09:30"), "09:30:00");
  assert.equal(normalizeTime("09:30:15"), "09:30:15");
});
