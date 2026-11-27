/**
 * โครงสร้างไฟล์: api/modules/employees/routes.js
 * หน้าที่: ประกาศ HTTP endpoints ของโมดูล บัญชีและสิทธิ์พนักงาน
 * ลำดับการทำงาน: รับ Request → middleware/validation → service → ส่ง Response
 */

// HTTP endpoints สำหรับรายชื่อ/เพิ่ม/แก้พนักงาน; ตรวจ role ใน service.js
import{Router}from"express";import{requireRoles}from"../auth/session.js";import{EmployeesRepository}from"./repository.js";import{EmployeesService}from"./service.js";
export function createEmployeesModule({pool,authenticate}){const s=new EmployeesService(new EmployeesRepository(pool));const r=Router();r.get("/staff/employees",authenticate,requireRoles("management","superadmin"),ah(async(q,p)=>p.json(await s.list(q.query))));r.post("/staff/employees",authenticate,requireRoles("management","superadmin"),ah(async(q,p)=>p.status(201).json({data:await s.create(q.body,q.principal)})));r.patch("/staff/employees/:employeeId",authenticate,requireRoles("management","superadmin"),ah(async(q,p)=>p.json({data:await s.update(q.params.employeeId,q.body,q.principal)})));return{router:r};}function ah(h){return(q,p,n)=>Promise.resolve(h(q,p,n)).catch(n);}
