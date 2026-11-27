/**
 * โครงสร้างไฟล์: api/modules/chat/routes.js
 * หน้าที่: ประกาศ HTTP endpoints ของโมดูล ข้อความสนทนา
 * ลำดับการทำงาน: รับ Request → middleware/validation → service → ส่ง Response
 */

// HTTP endpoints สำหรับแชตลูกค้าและพนักงาน; สิทธิ์แต่ละ role กำหนดไว้ที่ route นี้
import{Router}from"express";import{requireRoles}from"../auth/session.js";import{ChatRepository}from"./repository.js";import{ChatService}from"./service.js";
export function createChatModule({pool,authenticate}){const s=new ChatService(new ChatRepository(pool));const r=Router();r.get("/chat/messages",authenticate,requireRoles("customer"),ah(async(q,p)=>p.json({data:await s.customerList(q.query,q.principal)})));r.post("/chat/messages",authenticate,requireRoles("customer"),ah(async(q,p)=>p.status(201).json({data:await s.customerSend(q.body,q.principal)})));r.get("/reception/chats",authenticate,requireRoles("reception","superadmin"),ah(async(q,p)=>p.json(await s.conversations(q.query))));r.get("/reception/chats/:customerId/messages",authenticate,requireRoles("reception","superadmin"),ah(async(q,p)=>p.json({data:await s.receptionList(q.params.customerId,q.query)})));r.post("/reception/chats/:customerId/messages",authenticate,requireRoles("reception","superadmin"),ah(async(q,p)=>p.status(201).json({data:await s.receptionSend(q.params.customerId,q.body,q.principal)})));r.delete("/reception/chats/:customerId/messages/:messageId",authenticate,requireRoles("reception","superadmin"),ah(async(q,p)=>{await s.deleteReceptionMessage(q.params.customerId,q.params.messageId,q.principal);p.status(204).end();}));return{router:r};}function ah(h){return(q,p,n)=>Promise.resolve(h(q,p,n)).catch(n);}
