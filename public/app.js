const $=id=>document.getElementById(id);
const form=$('defectForm'),submit=$('submitButton');
let liffId='',lineName='',molds=[];
const pendingKey='defectMonitorPending';
function value(id){return $(id).value.trim();}
function show(message,kind='error'){$('status').textContent=message;$('status').className=`status show ${kind}`;}
function localDate(date){const pad=n=>String(n).padStart(2,'0');return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;}
function asIso(input){const date=new Date(input);if(!Number.isFinite(date.getTime()))throw new Error('วันเวลาไม่ถูกต้อง');return date.toISOString();}
function minutes(start,end){return Math.round((new Date(end)-new Date(start))/60000);}
function resetForm(){localStorage.removeItem(pendingKey);form.reset();$('reporterName').value=lineName;$('foundAt').value=localDate(new Date());$('status').className='status';toggleType();}
window.showHome=()=>{$('homePage').style.display='';$('reportPage').style.display='none';$('reportHeader').style.display='none';};
window.showReport=()=>{$('homePage').style.display='none';$('reportPage').style.display='';$('reportHeader').style.display='';};
const reset=document.createElement('button');reset.type='button';reset.textContent='เริ่มรายการใหม่';reset.style.background='#fff';reset.style.color='#a94a00';reset.style.border='1px solid #d2c9c3';reset.addEventListener('click',()=>{if(confirm('เริ่มรายการใหม่? รายการเดิมอาจยังค้างในระบบ'))resetForm();});$('status').after(reset);
function toggleType(){
  const loss=value('recordType')==='Loss time',defect=value('recordType')==='Defect';
  $('lossPanel').classList.toggle('hidden',!loss);$('defectPanel').classList.toggle('hidden',!defect);
  for(const id of ['lossCategory','lossName','lossStatus','lossStartAt','lossEndAt','lossCause','lossCorrectiveAction'])$(id).required=loss;
  for(const id of ['defectName','ngQuantity','defectStatus','defectStartAt','defectEndAt','correctiveAction'])$(id).required=defect;
  $('photoSection').textContent=loss||defect?'รูปการแก้ไข (สูงสุด 5 รูป · ไม่บังคับ)':'รูป Condition ที่ปรับ (สูงสุด 5 รูป · ไม่บังคับ)';
  if(loss&&!value('lossStartAt'))$('lossStartAt').value=value('foundAt');
  if(defect&&!value('defectStartAt'))$('defectStartAt').value=value('foundAt');
  toggleOther();calculate();
}
function toggleOther(){const enabled=value('recordType')==='Loss time'&&value('lossCategory')==='อื่นๆ';$('lossCategoryOtherWrap').classList.toggle('hidden',!enabled);$('lossCategoryOther').required=enabled;}
function calculate(){for(const [start,end,target] of [['lossStartAt','lossEndAt','lossMinutes'],['defectStartAt','defectEndAt','defectMinutes']]){const n=value(start)&&value(end)?minutes(value(start),value(end)):0;$(target).value=String(Math.max(0,n));}}
function showMolds(){
  const input=value('moldNumber').toLocaleLowerCase(),suggestions=$('moldSuggestions');suggestions.replaceChildren();
  const found=molds.find(x=>x.number.toLocaleLowerCase()===input);
  $('moldName').textContent=found?.name||'พิมพ์ Number Mold หรือชื่อชิ้นงานเพื่อค้นหา';
  for(const item of molds.filter(x=>!input||`${x.number} ${x.name}`.toLocaleLowerCase().includes(input)).slice(0,25)){
    const option=document.createElement('button');option.type='button';option.className='suggestion';option.style.width='100%';option.style.margin='0';option.style.background='#fff';option.style.color='#352f2b';option.style.textAlign='left';option.textContent=`${item.number} · ${item.name}`;
    option.addEventListener('pointerdown',event=>{event.preventDefault();$('moldNumber').value=item.number;$('moldName').textContent=item.name;suggestions.classList.remove('show');});
    option.addEventListener('click',()=>{$('moldNumber').value=item.number;$('moldName').textContent=item.name;suggestions.classList.remove('show');});suggestions.append(option);
  }
  suggestions.classList.toggle('show',suggestions.childElementCount>0);
}
async function initialize(){
  $('foundAt').value=localDate(new Date());toggleType();
  try{
    const config=await (await fetch('/api/config')).json();liffId=config.liffId;
    if(!liffId||!window.liff)throw new Error('ยังไม่ได้ตั้งค่า LIFF_ID ของ Defect Monitor ใหม่');
    await liff.init({liffId});if(!liff.isLoggedIn()){liff.login();return;}
    let profile;try{profile=await liff.getProfile();}catch(error){console.warn('LINE profile unavailable:',error.message);}
    lineName=String(profile?.displayName||liff.getDecodedIDToken()?.name||'').trim();
    if(!lineName)throw new Error('ไม่พบชื่อบัญชี LINE กรุณาเปิด scope profile');
    $('lineName').textContent=lineName;$('reporterName').value=lineName;
    if(profile?.pictureUrl)$('profilePicture').src=profile.pictureUrl;
    const response=await fetch('/molds.json');if(!response.ok)throw new Error('โหลด Master Number Mold ไม่สำเร็จ');molds=await response.json();
    const draft=JSON.parse(localStorage.getItem(pendingKey)||'null');
    if(draft?.payload){for(const [key,item] of Object.entries(draft.payload)){const input=$(key);if(!input||typeof item!=='string')continue;input.value=/At$/.test(key)?localDate(new Date(item)):item;}toggleType();show('มีรายการค้าง กรุณาเลือกรูปเดิมในช่องที่ยังไม่อัปโหลด แล้วกดบันทึกอีกครั้ง','error');window.showReport();}
    submit.disabled=false;
  }catch(error){$('lineName').textContent='เปิดระบบไม่ได้';show(error.message);}
}
async function api(url,options={}){
  const token=liff.getIDToken();if(!token)throw new Error('LINE token หมดอายุ กรุณาเปิด LIFF ใหม่');
  const response=await fetch(url,{...options,headers:{...(options.headers||{}),authorization:`Bearer ${token}`}});
  const result=await response.json();if(!response.ok||!result.ok)throw new Error(result.error||`HTTP ${response.status}`);return result;
}
function createId(type){const now=new Date(),pad=n=>String(n).padStart(2,'0'),prefix=type==='Defect'?'DEF':type==='Loss time'?'LOS':'CON';return `${prefix}-${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${String(Math.floor(Math.random()*1000000)).padStart(6,'0')}`;}
function makePayload(){
  const type=value('recordType'),mold=molds.find(item=>item.number===value('moldNumber'));
  if(!mold)throw new Error('กรุณาเลือก Number Mold จากรายการ');
  const p={recordId:createId(type),reporterName:lineName,foundAt:asIso(value('foundAt')),machineNo:value('machineNo'),moldNumber:mold.number,moldName:mold.name,recordType:type,expectedSlots:[1,2,3,4,5].filter(i=>$(`image${i}`).files.length).map(String)};
  if(type==='Defect')Object.assign(p,{defectName:value('defectName'),ngQuantity:Number(value('ngQuantity')),defectStatus:value('defectStatus'),defectStartAt:asIso(value('defectStartAt')),defectEndAt:asIso(value('defectEndAt')),correctiveAction:value('correctiveAction')});
  if(type==='Loss time')Object.assign(p,{lossCategory:value('lossCategory'),lossCategoryOther:value('lossCategoryOther'),lossName:value('lossName'),lossStatus:value('lossStatus'),lossStartAt:asIso(value('lossStartAt')),lossEndAt:asIso(value('lossEndAt')),lossCause:value('lossCause'),lossCorrectiveAction:value('lossCorrectiveAction')});
  return p;
}
function notification(p,imageUrls){
  const theme=p.recordType==='Defect'?'#ef6c00':p.recordType==='Loss time'?'#1565c0':'#07883f';
  const txt=(v,c='#352f2b',s='xs')=>({type:'text',text:String(v),size:s,color:c,wrap:true});
  const row=(label,value)=>({type:'box',layout:'horizontal',spacing:'sm',contents:[{...txt(label,'#786e68'),flex:2},{...txt(value),flex:3,align:'end'}]});
  const contents=[row('เครื่อง',p.machineNo),row('Number Mold',p.moldNumber),row('ชื่อชิ้นงาน',p.moldName)];
  if(p.recordType==='Defect')contents.push(row('Defect',p.defectName),row('NG',`${p.ngQuantity} ชิ้น`),row('สถานะ',p.defectStatus));
  if(p.recordType==='Loss time')contents.push(row('ประเภท Loss',p.lossCategoryOther||p.lossCategory),row('ชื่อ Loss',p.lossName),row('Loss',`${minutes(p.lossStartAt,p.lossEndAt)} นาที`),row('สถานะ',p.lossStatus));
  contents.push(txt(`ผู้บันทึก: ${p.reporterName}`,'#786e68'),txt(`เลขที่ ${p.recordId}`,'#9b9997','xxs'));
  const bubble={type:'bubble',size:'kilo',header:{type:'box',layout:'horizontal',backgroundColor:theme,paddingAll:'md',contents:[txt(`${p.recordType.toUpperCase()} MONITOR`,'#ffffff','md')]},body:{type:'box',layout:'vertical',spacing:'sm',paddingAll:'md',contents}};
  if(imageUrls.length)bubble.hero={type:'box',layout:'horizontal',spacing:'xs',height:'105px',contents:imageUrls.map((url,i)=>({type:'image',url,size:'full',aspectRatio:'1:1',aspectMode:'cover',flex:1,action:{type:'uri',label:`ดูรูป ${i+1}`,uri:url}}))};
  return {type:'flex',altText:`${p.recordType} · ${p.machineNo} · ${p.moldNumber}`,contents:bubble};
}
async function submitForm(event){
  event.preventDefault();submit.disabled=true;
  try{
    if(!lineName)throw new Error('กรุณาเข้าใช้ผ่าน LINE LIFF');
    let pending=JSON.parse(localStorage.getItem(pendingKey)||'null');
    if(!pending){pending={payload:makePayload()};localStorage.setItem(pendingKey,JSON.stringify(pending));}
    const p=pending.payload;show(`กำลังบันทึก ${p.recordId}…`,'success');
    let {record}=await api('/api/records',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)});
    for(const slot of p.expectedSlots){
      if(record.images.includes(slot))continue;
      const file=$(`image${slot}`).files[0];if(!file)throw new Error(`กรุณาเลือกรูปเดิมในช่องรูปที่ ${slot} เพื่อทำรายการต่อ`);
      show(`กำลังอัปโหลดรูป ${slot}…`,'success');
      const body=new FormData();body.append('image',file);
      ({record}=await api(`/api/records/${encodeURIComponent(p.recordId)}/images/${slot}`,{method:'POST',body}));
    }
    await api(`/api/records/${encodeURIComponent(p.recordId)}/complete`,{method:'POST'});
    if(!liff.isInClient()||liff.getContext()?.type!=='group')throw new Error('บันทึกครบแล้ว กรุณาเปิด LIFF จากกลุ่ม LINE เพื่อส่งแจ้งเตือน');
    if(localStorage.getItem(`defectNotified:${p.recordId}`)!=='sent'){
      show('บันทึกครบแล้ว · กำลังแจ้ง LINE…','success');
      const {images}=await api(`/api/records/${encodeURIComponent(p.recordId)}/notification-images`);
      await liff.sendMessages([notification(p,images.map(url=>new URL(url,location.origin).href))]);
      localStorage.setItem(`defectNotified:${p.recordId}`,'sent');
    }
    try{await api(`/api/records/${encodeURIComponent(p.recordId)}/notified`,{method:'POST'});}catch(error){console.warn('Notification acknowledgement delayed:',error.message);}
    localStorage.removeItem(pendingKey);show(`บันทึกและแจ้ง LINE สำเร็จ\nเลขที่ ${p.recordId}`,'success');
    form.reset();$('reporterName').value=lineName;submit.disabled=false;
    setTimeout(()=>liff.closeWindow(),1200);
  }catch(error){show(error.message||String(error));submit.disabled=false;}
}
$('recordType').addEventListener('change',toggleType);$('lossCategory').addEventListener('change',toggleOther);
for(const id of ['lossStartAt','lossEndAt','defectStartAt','defectEndAt'])$(id).addEventListener('change',calculate);
$('moldNumber').addEventListener('input',showMolds);$('moldNumber').addEventListener('focus',showMolds);
document.addEventListener('click',event=>{if(!event.target.closest('.autocomplete'))$('moldSuggestions').classList.remove('show');});
form.addEventListener('submit',submitForm);initialize();
