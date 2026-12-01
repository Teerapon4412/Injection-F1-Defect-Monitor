import express from 'express';
import multer from 'multer';
import pg from 'pg';
import {google} from 'googleapis';
import {Readable} from 'node:stream';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHmac,timingSafeEqual} from 'node:crypto';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import {isDeepStrictEqual} from 'node:util';

const app=express();
const db=new pg.Pool({connectionString:process.env.DATABASE_URL});
const required=['DATABASE_URL','LINE_CHANNEL_ID','LIFF_ID','GOOGLE_OAUTH_CLIENT_ID','GOOGLE_OAUTH_CLIENT_SECRET','GOOGLE_OAUTH_REFRESH_TOKEN','GOOGLE_DRIVE_FOLDER_ID','ADMIN_TOKEN'];
const missing=required.filter(key=>!process.env[key]);
if(missing.length)console.warn('Missing configuration:',missing.join(', '));
const oauth=new google.auth.OAuth2(process.env.GOOGLE_OAUTH_CLIENT_ID,process.env.GOOGLE_OAUTH_CLIENT_SECRET);
oauth.setCredentials({refresh_token:process.env.GOOGLE_OAUTH_REFRESH_TOKEN});
const drive=google.drive({version:'v3',auth:oauth});
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1}});
const validId=id=>/^(DEF|LOS|CON)-[0-9]{8}-[0-9]{6}-[0-9]{3,6}$/.test(String(id||''));
const validSlot=slot=>/^[1-5]$/.test(String(slot||''));
app.use(express.json({limit:'64kb'}));
app.use(express.static(path.resolve('public')));

async function lineUser(req,res,next){
  try{
    const token=(req.headers.authorization||'').replace(/^Bearer /,'');
    if(!token||!process.env.LINE_CHANNEL_ID)return res.status(401).json({ok:false,error:'กรุณาเปิดผ่าน LINE LIFF'});
    const body=new URLSearchParams({id_token:token,client_id:process.env.LINE_CHANNEL_ID});
    const response=await fetch('https://api.line.me/oauth2/v2.1/verify',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body});
    const data=await response.json();
    if(!response.ok||!data.sub||String(data.aud)!==String(process.env.LINE_CHANNEL_ID))return res.status(401).json({ok:false,error:'LINE token ไม่ผ่านการตรวจสอบหรือหมดอายุ กรุณาเปิด LIFF ใหม่'});
    req.userId=data.sub;req.lineName=data.name||'';next();
  }catch(error){next(error);}
}
function admin(req,res,next){
  if(!process.env.ADMIN_TOKEN||req.headers['x-admin-token']!==process.env.ADMIN_TOKEN)return res.status(401).json({ok:false,error:'ไม่มีสิทธิ์ดูรายงาน'});
  next();
}
function minutes(start,end){return Math.round((Date.parse(end)-Date.parse(start))/60000);}
function validate(p){
  if(!p||typeof p!=='object'||Array.isArray(p)||!validId(p.recordId))throw new Error('เลขที่รายการไม่ถูกต้อง');
  for(const key of ['reporterName','foundAt','machineNo','moldNumber','recordType'])if(!String(p[key]||'').trim())throw new Error(`กรุณากรอก ${key}`);
  if(!['Defect','Loss time','Condition'].includes(p.recordType)||!Number.isFinite(Date.parse(p.foundAt)))throw new Error('ประเภทหรือวันเวลาไม่ถูกต้อง');
  if(!p.recordId.startsWith(({Defect:'DEF','Loss time':'LOS',Condition:'CON'})[p.recordType]+'-'))throw new Error('ประเภทไม่ตรงกับเลขที่รายการ');
  for(const key of Object.keys(p))if(typeof p[key]==='string'&&p[key].length>2000)throw new Error('ข้อความยาวเกินไป');
  if(!Array.isArray(p.expectedSlots)||p.expectedSlots.length>5||new Set(p.expectedSlots.map(String)).size!==p.expectedSlots.length||p.expectedSlots.some(slot=>!validSlot(slot)))throw new Error('จำนวนรูปไม่ถูกต้อง');
  if(p.recordType==='Defect'){
    for(const key of ['defectName','defectStatus','defectStartAt','defectEndAt','correctiveAction'])if(!String(p[key]||'').trim())throw new Error(`กรุณากรอก ${key}`);
    if(!Number.isSafeInteger(Number(p.ngQuantity))||Number(p.ngQuantity)<1||!Number.isFinite(minutes(p.defectStartAt,p.defectEndAt))||minutes(p.defectStartAt,p.defectEndAt)<=0)throw new Error('จำนวน NG หรือช่วงเวลา Defect ไม่ถูกต้อง');
  }
  if(p.recordType==='Loss time'){
    for(const key of ['lossCategory','lossName','lossStatus','lossStartAt','lossEndAt','lossCause','lossCorrectiveAction'])if(!String(p[key]||'').trim())throw new Error(`กรุณากรอก ${key}`);
    if(p.lossCategory==='อื่นๆ'&&!String(p.lossCategoryOther||'').trim())throw new Error('กรุณาระบุประเภท Loss อื่นๆ');
    if(!Number.isFinite(minutes(p.lossStartAt,p.lossEndAt))||minutes(p.lossStartAt,p.lossEndAt)<=0)throw new Error('ช่วงเวลา Loss ไม่ถูกต้อง');
  }
}
function exposed(row){return {recordId:row.record_id,reporterName:row.reporter_name,foundAt:row.found_at,machineNo:row.machine_no,moldNumber:row.mold_number,moldName:row.mold_name,recordType:row.record_type,resultStatus:row.result_status,ngQuantity:row.ng_quantity,lossMinutes:row.loss_minutes,defectMinutes:row.defect_minutes,details:row.details,images:Object.keys(row.images||{}).sort(),status:row.status,notificationStatus:row.notification_status};}
const signature=(id,slot,expires)=>createHmac('sha256',process.env.GOOGLE_OAUTH_CLIENT_SECRET||'').update(`defect-image-v1:${id}:${slot}:${expires}`).digest('hex');
const imagePath=(id,slot)=>{const expires=Math.floor(Date.now()/1000)+365*86400;return `/api/images/${encodeURIComponent(id)}/${slot}?expires=${expires}&signature=${signature(id,slot,expires)}`;};
app.get('/health',(_req,res)=>res.json({ok:true}));
app.get('/api/config',(_req,res)=>res.json({liffId:process.env.LIFF_ID||''}));
app.post('/api/records',lineUser,async(req,res,next)=>{
  try{
    const p=req.body;try{validate(p);if(req.lineName&&p.reporterName!==req.lineName)throw new Error('ชื่อผู้บันทึกไม่ตรงกับบัญชี LINE');}catch(error){return res.status(400).json({ok:false,error:error.message});}
    const resultStatus=p.recordType==='Defect'?p.defectStatus:p.recordType==='Loss time'?p.lossStatus:'';
    const values=[p.recordId,req.userId,p.reporterName,p.foundAt,p.machineNo,p.moldNumber,String(p.moldName||''),p.recordType,resultStatus,p.recordType==='Defect'?Number(p.ngQuantity):0,p.recordType==='Loss time'?minutes(p.lossStartAt,p.lossEndAt):0,p.recordType==='Defect'?minutes(p.defectStartAt,p.defectEndAt):0,JSON.stringify(p),JSON.stringify(p.expectedSlots.map(String))];
    await db.query(`INSERT INTO defect_monitor_records(record_id,user_id,reporter_name,found_at,machine_no,mold_number,mold_name,record_type,result_status,ng_quantity,loss_minutes,defect_minutes,details,expected_slots)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb) ON CONFLICT(record_id) DO NOTHING`,values);
    const {rows:[row]}=await db.query('SELECT * FROM defect_monitor_records WHERE record_id=$1',[p.recordId]);
    if(row.user_id!==req.userId||!isDeepStrictEqual(row.details,p))return res.status(409).json({ok:false,error:'รายการนี้มีข้อมูลเดิมต่างจากแบบฟอร์ม กรุณาตรวจรายการค้าง'});
    res.json({ok:true,record:exposed(row)});
  }catch(error){next(error);}
});
app.get('/api/records/:id',lineUser,async(req,res,next)=>{
  try{const {rows:[row]}=await db.query('SELECT * FROM defect_monitor_records WHERE record_id=$1 AND user_id=$2',[req.params.id,req.userId]);if(!row)return res.status(404).json({ok:false,error:'ไม่พบรายการ'});res.json({ok:true,record:exposed(row)});}catch(error){next(error);}
});
app.post('/api/records/:id/images/:slot',lineUser,upload.single('image'),async(req,res,next)=>{
  try{
    const {id,slot}=req.params;
    if(!validId(id)||!validSlot(slot)||!req.file||!['image/jpeg','image/png','image/webp'].includes(req.file.mimetype))return res.status(400).json({ok:false,error:'รูปต้องเป็น JPG, PNG หรือ WEBP ไม่เกิน 5 MB'});
    const {rows:[row]}=await db.query('SELECT * FROM defect_monitor_records WHERE record_id=$1 AND user_id=$2',[id,req.userId]);
    if(!row)return res.status(404).json({ok:false,error:'ไม่พบรายการ'});
    if(!row.expected_slots.includes(slot))return res.status(400).json({ok:false,error:'ช่องรูปไม่ตรงกับรายการ'});
    if(row.images[slot])return res.json({ok:true,record:exposed(row)});
    if(row.status==='complete')return res.status(409).json({ok:false,error:'รายการนี้เสร็จแล้ว'});
    const name=`${id}_photo_${slot}.jpg`;
    const prior=await drive.files.list({q:`name = '${name}' and '${process.env.GOOGLE_DRIVE_FOLDER_ID}' in parents and trashed = false`,fields:'files(id,name)',pageSize:10});
    if((prior.data.files||[]).length>1)throw new Error('พบรูปซ้ำใน Drive กรุณาตรวจรายการ');
    const converted=await sharp(req.file.buffer,{limitInputPixels:40000000}).rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
    const file=prior.data.files?.[0]||(await drive.files.create({requestBody:{name,parents:[process.env.GOOGLE_DRIVE_FOLDER_ID]},media:{mimeType:'image/jpeg',body:Readable.from(converted)},fields:'id'})).data;
    const {rows:[saved]}=await db.query("UPDATE defect_monitor_records SET images=images || jsonb_build_object($3::text,$4::text),updated_at=now() WHERE record_id=$1 AND user_id=$2 AND status='pending' RETURNING *",[id,req.userId,slot,file.id]);
    if(!saved)return res.status(409).json({ok:false,error:'รายการนี้เสร็จแล้ว'});
    res.json({ok:true,record:exposed(saved)});
  }catch(error){next(error);}
});
app.post('/api/records/:id/complete',lineUser,async(req,res,next)=>{
  try{
    const {rows:[current]}=await db.query('SELECT * FROM defect_monitor_records WHERE record_id=$1 AND user_id=$2',[req.params.id,req.userId]);
    if(!current)return res.status(404).json({ok:false,error:'ไม่พบรายการ'});
    if(current.status==='complete')return res.json({ok:true,record:exposed(current)});
    if(current.expected_slots.some(slot=>!current.images[slot]))return res.status(409).json({ok:false,error:'รูปยังอัปโหลดไม่ครบ กรุณาลองอีกครั้ง'});
    const {rows:[saved]}=await db.query("UPDATE defect_monitor_records SET status='complete',updated_at=now() WHERE record_id=$1 AND user_id=$2 RETURNING *",[req.params.id,req.userId]);
    res.json({ok:true,record:exposed(saved)});
  }catch(error){next(error);}
});
app.get('/api/records/:id/notification-images',lineUser,async(req,res,next)=>{
  try{const {rows:[row]}=await db.query("SELECT * FROM defect_monitor_records WHERE record_id=$1 AND user_id=$2 AND status='complete'",[req.params.id,req.userId]);if(!row)return res.status(404).json({ok:false,error:'ไม่พบรายการที่บันทึกครบ'});res.json({ok:true,images:Object.keys(row.images).sort().map(slot=>imagePath(req.params.id,slot))});}catch(error){next(error);}
});
app.get('/api/images/:id/:slot',async(req,res,next)=>{
  try{
    const {id,slot}=req.params,{expires,signature:provided}=req.query;
    if(!validId(id)||!validSlot(slot)||typeof expires!=='string'||!/^\d{10}$/.test(expires)||Number(expires)<Date.now()/1000||typeof provided!=='string'||!(/^[a-f0-9]{64}$/.test(provided))||!process.env.GOOGLE_OAUTH_CLIENT_SECRET)return res.status(403).end();
    if(!timingSafeEqual(Buffer.from(provided,'hex'),Buffer.from(signature(id,slot,expires),'hex')))return res.status(403).end();
    const {rows:[row]}=await db.query("SELECT images FROM defect_monitor_records WHERE record_id=$1 AND status='complete'",[id]);
    if(!row?.images?.[slot])return res.status(404).end();
    const response=await drive.files.get({fileId:row.images[slot],alt:'media'},{responseType:'stream'});
    res.set({'content-type':'image/jpeg','cache-control':'public, max-age=86400','x-content-type-options':'nosniff'});
    response.data.on('error',next).pipe(res);
  }catch(error){next(error);}
});
app.post('/api/records/:id/notified',lineUser,async(req,res,next)=>{
  try{const {rows:[row]}=await db.query("UPDATE defect_monitor_records SET notification_status='sent',updated_at=now() WHERE record_id=$1 AND user_id=$2 AND status='complete' RETURNING *",[req.params.id,req.userId]);if(!row)return res.status(404).json({ok:false,error:'ไม่พบรายการ'});res.json({ok:true,record:exposed(row)});}catch(error){next(error);}
});
function filter(query){
  const values=[],conditions=["status='complete'"];
  const add=(column,value)=>{values.push(value);conditions.push(`${column}=$${values.length}`);};
  if(query.type){if(!['Defect','Loss time','Condition'].includes(query.type))throw new Error('ประเภทไม่ถูกต้อง');add('record_type',query.type);}
  if(query.machine){if(typeof query.machine!=='string'||query.machine.length>40)throw new Error('เครื่องไม่ถูกต้อง');add('machine_no',query.machine);}
  if(query.from){if(!/^\d{4}-\d{2}-\d{2}$/.test(query.from))throw new Error('วันที่ไม่ถูกต้อง');values.push(query.from);conditions.push(`(found_at AT TIME ZONE 'Asia/Bangkok')::date >= $${values.length}::date`);}
  if(query.to){if(!/^\d{4}-\d{2}-\d{2}$/.test(query.to))throw new Error('วันที่ไม่ถูกต้อง');values.push(query.to);conditions.push(`(found_at AT TIME ZONE 'Asia/Bangkok')::date <= $${values.length}::date`);}
  return {where:conditions.length?' WHERE '+conditions.join(' AND '):'',values};
}
app.get('/api/report',admin,async(req,res,next)=>{
  try{
    let f;try{f=filter(req.query);}catch(error){return res.status(400).json({ok:false,error:error.message});}
    const {where,values}=f;
    const [stats,machines,defects,losses,days,records,options]=await Promise.all([
      db.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE record_type='Defect')::int AS defect_events,COUNT(*) FILTER(WHERE record_type='Loss time')::int AS loss_events,COUNT(*) FILTER(WHERE record_type='Condition')::int AS condition_events,COALESCE(SUM(ng_quantity),0)::int AS ng_quantity,COALESCE(SUM(loss_minutes),0)::int AS loss_minutes,COUNT(*) FILTER(WHERE result_status IN ('กำลังแก้ไข','ติดตามต่อ'))::int AS open_cases FROM defect_monitor_records${where}`,values),
      db.query(`SELECT machine_no AS name,COUNT(*)::int AS total,COALESCE(SUM(ng_quantity),0)::int AS ng,COALESCE(SUM(loss_minutes),0)::int AS minutes FROM defect_monitor_records${where} GROUP BY machine_no ORDER BY total DESC`,values),
      db.query(`SELECT details->>'defectName' AS name,COUNT(*)::int AS total,COALESCE(SUM(ng_quantity),0)::int AS ng FROM defect_monitor_records${where?where+' AND':' WHERE'} record_type='Defect' GROUP BY 1 ORDER BY ng DESC LIMIT 12`,values),
      db.query(`SELECT details->>'lossCategory' AS name,COUNT(*)::int AS total,COALESCE(SUM(loss_minutes),0)::int AS minutes FROM defect_monitor_records${where?where+' AND':' WHERE'} record_type='Loss time' GROUP BY 1 ORDER BY minutes DESC LIMIT 12`,values),
      db.query(`SELECT to_char(found_at AT TIME ZONE 'Asia/Bangkok','YYYY-MM-DD') AS day,COUNT(*)::int AS total FROM defect_monitor_records${where} GROUP BY 1 ORDER BY day DESC LIMIT 30`,values),
      db.query(`SELECT * FROM defect_monitor_records${where} ORDER BY found_at DESC,record_id DESC LIMIT 200`,values),
      db.query('SELECT DISTINCT machine_no FROM defect_monitor_records ORDER BY machine_no')
    ]);
    res.json({ok:true,stats:stats.rows[0],machines:machines.rows,defects:defects.rows,losses:losses.rows,days:days.rows.reverse(),records:records.rows.map(exposed),machineOptions:options.rows.map(x=>x.machine_no)});
  }catch(error){next(error);}
});
app.get('/api/report/export',admin,async(req,res,next)=>{
  try{
    let f;try{f=filter(req.query);}catch(error){return res.status(400).json({ok:false,error:error.message});}
    const {rows}=await db.query(`SELECT * FROM defect_monitor_records${f.where} ORDER BY found_at DESC`,f.values);
    const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Defect Monitor',{views:[{state:'frozen',ySplit:1}]});
    sheet.columns=[['เลขที่บันทึก','recordId',33],['เวลาพบปัญหา','foundAt',24],['ประเภท','recordType',17],['เครื่องจักร','machineNo',15],['Number Mold','moldNumber',18],['ชื่อชิ้นงาน','moldName',35],['ชื่อ Defect / Loss','name',26],['ประเภท Loss','lossCategory',22],['NG (ชิ้น)','ngQuantity',14],['Loss (นาที)','lossMinutes',16],['แก้ไข Defect (นาที)','defectMinutes',20],['สถานะ','resultStatus',18],['รายละเอียด','details',48],['ผู้บันทึก LINE','reporterName',28],['จำนวนรูป','imageCount',12],['แจ้ง LINE','notificationStatus',16]].map(([header,key,width])=>({header,key,width}));
    sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFE76B18'}};sheet.autoFilter='A1:P1';
    for(const row of rows){const d=row.details||{};sheet.addRow({recordId:row.record_id,foundAt:new Date(new Date(row.found_at).getTime()+7*3600000),recordType:row.record_type,machineNo:row.machine_no,moldNumber:row.mold_number,moldName:row.mold_name,name:d.defectName||d.lossName||'',lossCategory:d.lossCategory||'',ngQuantity:row.ng_quantity,lossMinutes:row.loss_minutes,defectMinutes:row.defect_minutes,resultStatus:row.result_status,details:d.correctiveAction||d.lossCause||'',reporterName:row.reporter_name,imageCount:Object.keys(row.images||{}).length,notificationStatus:row.notification_status}).getCell('foundAt').numFmt='dd/mm/yyyy hh:mm';}
    const bytes=await book.xlsx.writeBuffer();res.set({'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':'attachment; filename="Injection_F1_Defect_Monitor.xlsx"','cache-control':'no-store'});res.send(Buffer.from(bytes));
  }catch(error){next(error);}
});
app.get('/api/report/:id/image/:slot',admin,async(req,res,next)=>{
  try{if(!validSlot(req.params.slot))return res.status(400).end();const {rows:[row]}=await db.query('SELECT images FROM defect_monitor_records WHERE record_id=$1',[req.params.id]);if(!row?.images?.[req.params.slot])return res.status(404).end();const response=await drive.files.get({fileId:row.images[req.params.slot],alt:'media'},{responseType:'stream'});res.set('content-type','image/jpeg');response.data.on('error',next).pipe(res);}catch(error){next(error);}
});
app.use((error,_req,res,_next)=>{console.error('Request failed:',String(error.code||error.message||'unknown').slice(0,100));if(res.headersSent)return res.destroy();res.status(error.code==='LIMIT_FILE_SIZE'?413:500).json({ok:false,error:error.code==='LIMIT_FILE_SIZE'?'รูปเกิน 5 MB':'ระบบขัดข้อง กรุณาตรวจรายการก่อนลองอีกครั้ง'});});
if(process.env.DATABASE_URL){const ddl=await readFile(new URL('./schema.sql',import.meta.url),'utf8');await db.query(ddl);}
app.listen(process.env.PORT||3000,()=>console.log('Defect Monitor listening'));
