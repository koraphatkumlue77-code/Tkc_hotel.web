/**
 * โครงสร้างไฟล์: api/test/frontend-auth.test.js
 * หน้าที่: Unit/contract test สำหรับพฤติกรรมของระบบ
 * ลำดับการทำงาน: เตรียมข้อมูลจำลอง → เรียกส่วนที่ทดสอบ → assert ผลลัพธ์และกรณีผิดพลาด
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("browser authentication uses the real API for register, login, restore, and logout", async () => {
  const [source, html] = await Promise.all([
    readFile(path.join(root, "script.js"), "utf8"),
    readFile(path.join(root, "index.html"), "utf8")
  ]);
  for (const route of [
    "/api/auth/register",
    "/api/auth/login",
    "/api/auth/me",
    "/api/auth/logout",
    "/api/auth/profile",
    "/api/auth/change-password"
  ]) {
    assert.ok(source.includes(route), route);
  }
  for (const id of [
    "customer-profile",
    "customer-profile-toggle",
    "customer-profile-menu",
    "profile-full-name",
    "profile-registered-at",
    "profile-edit-dialog",
    "change-password-dialog"
  ]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(source, /customerProfile\.hidden = false/);
  assert.match(source, /customerLoginButton\.hidden = true/);
  assert.match(source, /employeeLoginButton\.hidden = true/);
  assert.doesNotMatch(source, /ผ่านการตรวจฟอร์มสมัครในโหมดทดลอง/);
  assert.doesNotMatch(source, /เข้าสู่ระบบลูกค้าในโหมดทดลอง/);
});

test("browser room search uses the real room catalog and availability APIs", async () => {
  const source = await readFile(path.join(root, "script.js"), "utf8");
  assert.match(source, /\/api\/room-types/);
  assert.match(source, /\/api\/rooms\/availability/);
  assert.doesNotMatch(source, /โหมดทดลองยังไม่ตรวจห้องว่างจริง/);
  assert.match(source, /record\.id/);
  assert.doesNotMatch(source, /find\(item => item\.name === record\.name\)/);
  assert.match(source, /โหลดประเภทห้องไม่สำเร็จ/);
  assert.match(source, /alt="\$\{escapeHtml\(room\.name\)\}"/);
});

test("browser booking flow creates and reloads customer bookings through the API", async () => {
  const [source, html] = await Promise.all([
    readFile(path.join(root, "script.js"), "utf8"),
    readFile(path.join(root, "index.html"), "utf8")
  ]);
  assert.match(source, /apiFetch\('\/api\/bookings'/);
  assert.match(source, /apiFetch\('\/api\/bookings\/mine\?limit=50'/);
  assert.match(source, /apiFetch\(`\/api\/bookings\/\$\{item\.id\}`/);
  assert.match(source, /data-cancel-booking/);
  assert.match(source, /ยอดรวมจากระบบ/);
  assert.match(html, /รายการนี้โหลดจากฐานข้อมูลและยังคงอยู่หลังรีเฟรชหน้าเว็บ/);
  assert.doesNotMatch(html, /id="slip-upload-input"[^>]*required/);
});

test("browser payment flow uses persistent proof, review, receipt, and summary APIs", async () => {
  const [source, html] = await Promise.all([
    readFile(path.join(root, "script.js"), "utf8"),
    readFile(path.join(root, "index.html"), "utf8")
  ]);
  for (const route of [
    "/api/accounting/payments?status=SUBMITTED",
    "/api/accounting/financial-summary",
    "/payment-proof",
    "/payment-proof/resubmit",
    "/api/staff/bookings/"
  ]) {
    assert.ok(source.includes(route), route);
  }
  assert.match(source, /new FormData/);
  assert.match(source, /\/approve/);
  assert.match(source, /\/reject/);
  assert.match(html, /id="reception-payment-form"/);
  assert.match(html, /name="bookingCode"/);
  assert.match(html, /name="settlementAction"/);
  // เลขรายการชำระเงินถูกสร้างฝั่งเซิร์ฟเวอร์อัตโนมัติ ไม่มีช่องให้พนักงานกรอกมือ
  assert.doesNotMatch(html, /name="reference"/);
  assert.match(source, /payment\.reference/);
  assert.match(html, /name="proof"/);
  assert.match(html, /id="reception-room-type-filter"/);
  assert.match(source, /\/api\/staff\/settlements\/preview/);
  assert.match(source, /-settlement/);
  assert.match(source, /roomTypeId/);
  assert.match(html, /id="accounting-financial-summary"/);
  assert.match(html, /id="executive-financial-summary"/);
  assert.doesNotMatch(source, /const demoBookings/);
  assert.doesNotMatch(source, /samplePayment/);
  assert.doesNotMatch(html, /data-review-sample/);
});

test("staff booking history loads live list and detail instead of fixed sample records", async () => {
  const [source, html] = await Promise.all([
    readFile(path.join(root, "script.js"), "utf8"),
    readFile(path.join(root, "index.html"), "utf8")
  ]);
  // URL ถูกประกอบด้วย URLSearchParams ไม่ได้เขียนเป็นข้อความตรงตัว
  assert.match(source, /new URLSearchParams\(\{ page: '1', limit: '50' \}\)/);
  assert.match(source, /apiFetch\(`\/api\/staff\/bookings\?\$\{params\}`\)/);
  assert.match(source, /apiFetch\(`\/api\/staff\/bookings\/\$\{bookingId\}`/);
  assert.match(source, /renderStaffBookingHistory/);
  assert.match(source, /booking\.customer\.fullName/);
  // ป้ายกำกับยอดค่าบริการตอน Check-out เปลี่ยนถ้อยคำเป็น "ค่าบริการเสริม"
  assert.match(source, /ค่าบริการเสริม/);
  assert.match(source, /booking\.services/);
  assert.match(source, /booking\.tours/);
  assert.match(html, /id="reception-booking-list"/);
  assert.match(source, /#reception-booking-list/);
  assert.doesNotMatch(source, /innerHTML = getBookingHistoryHTML/);
});

test("facility booking uses persistent service, attraction, and tour APIs", async () => {
  const [source, html] = await Promise.all([
    readFile(path.join(root, "script.js"), "utf8"),
    readFile(path.join(root, "index.html"), "utf8")
  ]);
  for (const route of ["/api/services", "/api/tours/rounds", "/tours", "/services"]) {
    assert.ok(source.includes(route), route);
  }
  assert.match(html, /id="facility-booking-room"/);
  for (const id of [
    "facility-location", "facility-guest-decrease", "facility-guests",
    "facility-guest-increase", "facility-total"
  ]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(source, /\/api\/services\/\$\{[^}]+\}\/rounds/);
  assert.ok(source.includes("/tours/party"));
  assert.match(source, /startTime:\s*facilityForm\.elements\.time\.value/);
  assert.match(source, /quantity:\s*Number\(facilityForm\.elements\.guests\.value\)/);
  assert.match(source, /\?\s*'ฟรี'/);
  assert.match(source, /const confirmButton = event\.currentTarget/);
  assert.doesNotMatch(source, /finally\s*\{\s*event\.currentTarget\.disabled/);
  assert.doesNotMatch(source, /button\.dataset\.facility === 'sunset'[\s\S]{0,300}\/api\/attractions/);
  assert.doesNotMatch(source, /ยกเลิกการจองบริการทดลองแล้ว/);
  assert.doesNotMatch(source, /ยืนยันการจองบริการทดลองแล้ว/);
  assert.ok(source.includes("/api/staff/promotions"));
  assert.ok(source.includes("/api/management/refunds"));
  assert.ok(source.includes("/refund-requests"));
  assert.ok(source.includes("/payout"));
  assert.match(html, /id="executive-refund-list"/);
  assert.match(html, /id="accounting-refund-list"/);
});

test("room operations UI uses persistent cleaning, damage, closure, and history APIs", async () => {
  const source = await readFile(path.join(root, "script.js"), "utf8");
  for (const route of [
    "/api/housekeeping/cleaning",
    "/api/housekeeping/rooms/",
    "/api/management/damages",
    "/api/management/rooms/",
    "/api/management/room-closures/",
    "/history"
  ]) assert.ok(source.includes(route), route);
  assert.match(source, /new FormData\(apiDamageForm\)/);
  assert.match(source, /expectedVersion/);
});

test("review, chat, employee, and audit UI uses Phase 9 APIs", async () => {
  const [source, html] = await Promise.all([
    readFile(path.join(root, "script.js"), "utf8"),
    readFile(path.join(root, "index.html"), "utf8")
  ]);
  for (const route of ["/api/reviews", "/reviews", "/api/chat/messages", "/api/reception/chats", "/api/staff/employees", "/api/management/audit"]) {
    assert.ok(source.includes(route), route);
  }
  assert.match(html, /id="public-review-list"/);
  assert.match(html, /id="reception-chat-customer"/);
  assert.match(html, /id="executive-audit-list"/);
});
