/**
 * โครงสร้างไฟล์: api/modules/chat/service.js
 * หน้าที่: กฎธุรกิจของโมดูล ข้อความสนทนา
 * ลำดับการทำงาน: รับข้อมูลที่ตรวจแล้ว → ตรวจสิทธิ์/กฎธุรกิจ → เรียก repository
 */

import { routeId } from "../payments/contracts.js"; import { conversationQuery,messageInput,messageQuery } from "./contracts.js";
export class ChatService{constructor(r){this.repository=r;} customerList(q,p){return this.repository.messages(p.id,messageQuery(q),"CUSTOMER");} customerSend(b,p){return this.repository.send(p.id,"CUSTOMER",null,messageInput(b),p);} conversations(q){return this.repository.conversations(conversationQuery(q));} receptionList(id,q){return this.repository.messages(routeId(id,"customerId"),messageQuery(q),"EMPLOYEE");} receptionSend(id,b,p){return this.repository.send(routeId(id,"customerId"),"EMPLOYEE",p.id,messageInput(b),p);} deleteReceptionMessage(customerId,messageId,p){return this.repository.deleteMessage(routeId(customerId,"customerId"),routeId(messageId,"messageId"),p);}}
