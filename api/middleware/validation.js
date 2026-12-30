/**
 * โครงสร้างไฟล์: api/middleware/validation.js
 * หน้าที่: ฟังก์ชัน validation ที่ทุกโมดูลใช้ร่วมกัน
 * ลำดับการทำงาน: ตรวจชนิด/รูปแบบ → normalize ค่า → โยน ApiError เมื่อข้อมูลไม่ถูกต้อง
 */

import { ApiError } from "./errors.js";

export function requireString(name, value, { min = 1, max = 255 } = {}) {
  if (typeof value !== "string") invalid(name);
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) invalid(name);
  return normalized;
}

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

export function requireEmail(name, value) {
  const email = requireString(name, normalizeEmail(value), { max: 255 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid(name);
  return email;
}

export function requireObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Request body must be a JSON object");
  }
  return value;
}

// โยน error 400 พร้อมชื่อช่องที่ผิด ทุกโมดูลใช้ตัวนี้ตัวเดียว
// ฟังก์ชันนี้ throw เอง เรียก invalid("ชื่อช่อง") ได้เลย ไม่ต้องเขียน throw นำหน้า
export function invalid(field) {
  throw new ApiError(400, "VALIDATION_ERROR", "Request validation failed", {
    fields: { [field]: "Invalid value" }
  });
}

// ตรวจตัวเลขจำนวนเต็มใน JSON body (ต้องเป็น number จริง ข้อความ "5" ไม่ผ่าน)
// ค่าจาก URL/query เป็นข้อความเสมอ ให้ใช้ routeInteger/queryInt ของโมดูลนั้นแทน
export function integer(value, field, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) invalid(field);
  return value;
}
