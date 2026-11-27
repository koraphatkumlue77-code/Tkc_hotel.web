/**
 * โครงสร้างไฟล์: api/modules/employees/contracts.js
 * หน้าที่: ตรวจสอบและแปลงข้อมูล Request ของโมดูล บัญชีและสิทธิ์พนักงาน
 * ลำดับการทำงาน: รับข้อมูลดิบ → validate/normalize → คืนข้อมูลที่ service ใช้ได้
 */

import{ApiError}from"../../middleware/errors.js";import{requireObject,requireString}from"../../middleware/validation.js";
const ROLES=["SUPERADMIN","RECEPTION","ACCOUNTING","HOUSEKEEPING","MANAGEMENT"];
export function employeeInput(body,needsPassword){const v=requireObject(body);const email=requireString("email",v.email,{max:255}).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))invalid("email");const role=requireString("role",v.role,{max:30}).toUpperCase();if(!ROLES.includes(role))invalid("role");if(typeof v.active!=="boolean")invalid("active");const result={name:requireString("name",v.name,{max:150}),email,department:requireString("department",v.department,{max:100}),role,active:v.active};if(needsPassword){const password=requireString("password",v.password,{min:12,max:128});if(!/[A-Za-z]/.test(password)||!/[0-9]/.test(password))invalid("password");result.password=password;}return result;}
export function employeeQuery(query){return{page:q(query.page??"1","page",1,100000),limit:q(query.limit??"20","limit",1,100)};}function q(v,f,min,max){if(typeof v!=="string"||!/^\d+$/.test(v))invalid(f);const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)invalid(f);return n;}function invalid(field){throw new ApiError(400,"VALIDATION_ERROR","Request validation failed",{fields:{[field]:"Invalid value"}});}
