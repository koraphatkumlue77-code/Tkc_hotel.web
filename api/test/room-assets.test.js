/**
 * โครงสร้างไฟล์: api/test/room-assets.test.js
 * หน้าที่: ตรวจว่ารูปห้องพักที่ script.js อ้างถึงมีไฟล์อยู่จริงและครบทุกประเภทห้อง
 * ลำดับการทำงาน: อ่าน script.js → ดึง path รูปทั้งหมด → ตรวจไฟล์บนดิสก์และนับจำนวนต่อห้อง
 */

import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOM_TYPES = ["standard", "deluxe", "superior", "family"];
const IMAGES_PER_ROOM = 5;

function roomImagePaths() {
  const source = readFileSync(path.join(REPOSITORY_ROOT, "script.js"), "utf8");
  return [...source.matchAll(/assets\/rooms\/[a-z0-9-]+\.jpg/g)].map(match => match[0]);
}

test("ทุกรูปห้องที่อ้างใน script.js มีไฟล์อยู่จริง", () => {
  const paths = roomImagePaths();
  assert.ok(paths.length > 0, "ไม่พบ path รูปห้องใน script.js เลย");
  const missing = [...new Set(paths)].filter(item => !existsSync(path.join(REPOSITORY_ROOT, item)));
  assert.deepEqual(missing, [], `ไฟล์รูปหายไป: ${missing.join(", ")}`);
});

test("ห้องทั้ง 4 ประเภทมีรูปครบ 5 รูป", () => {
  const paths = new Set(roomImagePaths());
  for (const roomType of ROOM_TYPES) {
    const owned = [...paths].filter(item => item.startsWith(`assets/rooms/${roomType}-`));
    assert.equal(
      owned.length,
      IMAGES_PER_ROOM,
      `ห้อง ${roomType} อ้างรูป ${owned.length} รูป ต้องการ ${IMAGES_PER_ROOM} รูป`
    );
  }
});
