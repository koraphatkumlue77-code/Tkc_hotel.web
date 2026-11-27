-- ============================================================================
-- โครงสร้างไฟล์: database/seed-employees.sql
-- หน้าที่: สร้างบัญชีพนักงานตั้งต้นครบ 5 role สำหรับเครื่องที่ติดตั้งใหม่
-- ลำดับการทำงาน: เลือก schema → เพิ่ม/ปรับบัญชีพนักงาน → ตรวจผลลัพธ์
-- ใช้หลัง schema.sql และ seed.sql
--
-- รหัสผ่านของแต่ละบัญชี (ตรงกับ password_hash ด้านล่าง):
--   superadmin@tkc-hotel.local      TkcAdmin#2026!A7
--   reception@tkc-hotel.local       TkcReception#2026!R8
--   accounting@tkc-hotel.local      TkcAccounting#2026!C9
--   housekeeping@tkc-hotel.local    TkcHousekeeping#2026!H6
--   management@tkc-hotel.local      TkcManagement#2026!M5
--
-- hash สร้างด้วย bcryptjs cost 12 ให้ตรงกับ AuthService ใน api/modules/auth/service.js
-- บัญชีชุดนี้มีไว้สำหรับเครื่อง local และการสาธิตเท่านั้น ห้ามใช้บน production
-- ไฟล์นี้รันซ้ำได้ การรันซ้ำจะรีเซ็ตรหัสผ่านและ role กลับเป็นค่าตั้งต้นในไฟล์นี้
-- ============================================================================

USE tkc_hotel_dev;

INSERT INTO Employee
    (department_name, role_name, name, email, password_hash, active)
VALUES
    ('Administration', 'SUPERADMIN', 'System Administrator',
     'superadmin@tkc-hotel.local',
     '$2b$12$oAyJkpyZdptr1wR2QXocR.seU2XQla0wlGHy.VXZNXGl0t7J.yDSa', 1),
    ('Front Office', 'RECEPTION', 'Reception Staff',
     'reception@tkc-hotel.local',
     '$2b$12$dFDDpVS8Qgy8Eh6icJVFFeZ6WOQc18sHG6gNOrEk1pxwtXTekSlMG', 1),
    ('Accounting', 'ACCOUNTING', 'Accounting Staff',
     'accounting@tkc-hotel.local',
     '$2b$12$XZBypQD1mbK7SC1ucMhd6u.BKpVMLWAHn32VK1nFlzbSI6RZQbpS.', 1),
    ('Housekeeping', 'HOUSEKEEPING', 'Housekeeping Staff',
     'housekeeping@tkc-hotel.local',
     '$2b$12$t/ijZctmqpGjXjhjOeYxhOYjHLkQBg7GtEi2bdYKctmYGWvblTH/O', 1),
    ('Management', 'MANAGEMENT', 'Management Staff',
     'management@tkc-hotel.local',
     '$2b$12$bV/QtdsQnZTrkHlQfa7Esu3dMerVQL8IWHKmuohvT6zIGuzcYik/m', 1)
ON DUPLICATE KEY UPDATE
    department_name = VALUES(department_name),
    role_name       = VALUES(role_name),
    name            = VALUES(name),
    password_hash   = VALUES(password_hash),
    active          = 1;

-- ตรวจผล: ต้องได้ 5 แถว role ละ 1 บัญชี และ active = 1 ทั้งหมด
SELECT employee_id, department_name, role_name, email, active
FROM Employee
ORDER BY employee_id;
