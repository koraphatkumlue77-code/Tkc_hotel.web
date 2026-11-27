/**
 * โครงสร้างไฟล์: api/modules/audit/contracts.js
 * หน้าที่: ตรวจสอบและแปลงข้อมูล Request ของโมดูล ประวัติการทำงาน (Audit)
 * ลำดับการทำงาน: รับข้อมูลดิบ → validate/normalize → คืนข้อมูลที่ service ใช้ได้
 */

import{ApiError}from"../../middleware/errors.js";
export function auditQuery(q){return{page:num(q.page??"1","page",1,100000),limit:num(q.limit??"20","limit",1,100),entityType:text(q.entityType,"entityType",50),action:text(q.action,"action",50),employeeId:q.employeeId===undefined?null:num(q.employeeId,"employeeId",1,Number.MAX_SAFE_INTEGER)};}function text(v,f,max){if(v===undefined)return null;if(typeof v!=="string"||!v.trim()||v.length>max)bad(f);return v.trim();}function num(v,f,min,max){if(typeof v!=="string"||!/^\d+$/.test(v))bad(f);const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)bad(f);return n;}function bad(field){throw new ApiError(400,"VALIDATION_ERROR","Request validation failed",{fields:{[field]:"Invalid value"}});}
