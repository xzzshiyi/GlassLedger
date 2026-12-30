// 账本的业务逻辑在 Scripting、小组件和记账页面复用。金额只按整数分保存。
function Ledger() {
  const expense = ['餐饮','咖啡','交通','购物','居家','娱乐','健康','学习','旅行','人情','宠物','其他']
  const income = ['工资','奖金','兼职','理财','红包','其他']
  const accounts = ['微信','支付宝','银行卡','现金','其他']
  const categories = t => t === 'out' ? expense : income
  const pad = i => String(i).padStart(2,'0')
  function date(d=new Date()) {
    return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())
  }
  const dayOK = s => typeof s === 'string' && /^(19|20|21)\d\d-\d\d-\d\d$/.test(s) && date(new Date(s+'T12:00:00'))===s
  const monthOK = s => typeof s==='string' && s.length===7 && dayOK(s+'-01')
  const fresh = () => ({format:'qingyu-1',revision:0,budgets:{},rows:[],privateWidget:false})
  const check = (ok,msg='文件内容不符合账本格式') => { if(!ok) throw Error(msg) }
  function cents(value) {
    const s=String(value).trim()
    if (!/^\d{1,9}(\.\d{0,2})?$/.test(s)) return null
    const [whole,frac='']=s.split('.')
    return Number(whole)*100 + Number((frac+'00').slice(0,2))
  }
  function amount(n,group=true) {
    const whole=String(Math.floor(Math.abs(n)/100))
    return (n<0?'−':'')+(group?whole.replace(/\B(?=(\d{3})+(?!\d))/g,','):whole)+'.'+pad(Math.abs(n)%100)
  }
  const money=n=>(n<0?'−':'')+'¥'+amount(Math.abs(n))
  const validSum=n=> Number.isSafeInteger(n) && n>=0 && n<=99999999999
  function validate(x) {
    check(x&&x.format==='qingyu-1'&&Number.isSafeInteger(x.revision)&&x.revision>=0&&typeof x.privateWidget==='boolean')
    check(x.displayName===undefined || (typeof x.displayName==="string" && x.displayName.length<=80))
    check(x.budgets && typeof x.budgets==='object' && !Array.isArray(x.budgets))
    for (const k of Object.keys(x.budgets)) check(monthOK(k)&&validSum(x.budgets[k]))
    check(Array.isArray(x.rows))
    const seen=new Set()
    let total=0
    for(const r of x.rows) {
      check(r&&typeof r.id==='string'&&/^[a-z0-9_-]{1,64}$/i.test(r.id)&&!seen.has(r.id))
      seen.add(r.id)
      check((r.type==='out'||r.type==='in') && categories(r.type).includes(r.cat) && accounts.includes(r.account))
      check(dayOK(r.day)&&typeof r.time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time))
      check(typeof r.note==='string'&&r.note.length<=100 && validSum(r.sum)&&r.sum>0)
      total+=r.sum
      check(Number.isSafeInteger(total),'账本金额超出安全范围')
    }
    return x
  }
  function stats(rows) {
    let add=0,sub=0
    for(const r of rows) { if(r.type==='in') add+=r.sum; else sub+=r.sum }
    return {inc:add,out:sub,net:add-sub}
  }
  const sorted=rows=>rows.slice().sort((a,b)=>(b.day+b.time).localeCompare(a.day+a.time))
  const monthly=(db,key)=>db.rows.filter(r=>r.day.slice(0,7)===key)
  function csv(db) {
    const safe=s=>'"'+(/^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/.test(s)?"'":'')+s.replace(/"/g,'""')+'"'
    return '\ufeff日期,时间,收支,分类,金额（元）,账户,备注\r\n'+sorted(db.rows).map(r=>[
      r.day,r.time,r.type==='out'?'支出':'收入',r.cat,amount(r.sum,false),r.account,safe(r.note)
    ].join(',')).join('\r\n')
  }
  return {expense,income,accounts,categories,pad,date,dayOK,monthOK,fresh,check,cents,amount,money,validate,stats,sorted,monthly,csv}
}
// 以本地日历为准，跨月和夏令时仍各取七个不同的自然日。
function lastWeek(L,db,on=L.date()){
  const days=[],index=new Map()
  for(let k=6;k>=0;k--){
    const d=new Date(on+'T12:00:00')
    d.setDate(d.getDate()-k)
    const date=L.date(d), slot={day:date,tag:k?'日一二三四五六'[d.getDay()]:'今',sum:0,count:0}
    days.push(slot);index.set(date,slot)
  }
  for(const r of db.rows){
    if(r.type!=='out')continue
    const slot=index.get(r.day)
    if(slot){slot.sum+=r.sum;slot.count++}
  }
  return {days,total:days.reduce((s,r)=>s+r.sum,0),peak:Math.max(...days.map(d=>d.sum)),today:days[6].sum}
}
// 预算和账目共用整数分精度，不把零头截成整元（包括不足一元、负值）。
function budgetMoney(n) {
  const abs=Math.abs(n)
  const whole=String(Math.floor(abs/100)).replace(/\B(?=(\d{3})+(?!\d))/g,',')
  return (n<0?'−':'')+'¥'+whole+'.'+String(abs%100).padStart(2,'0')
}
function budgetState(cap,out) {
  const ratio=cap?out/cap:0,p=cap?Math.floor(out*100/cap):0
  const pct=!cap?'未设':out===0?'0%':p<1?'<1%':p>9999?'9999%+':out>cap&&p===100?'>100%':ratio>.999&&p===99?'<100%':p+'%'
  return {cap,ratio,pct,filled:Math.min(1,ratio),over:cap>0&&out>cap,remaining:Math.abs(cap-out)}
}
// 小组件的圆环和柱形图使用同一组绘图指令生成，预览与设备采用相同的数值和坐标。
function widgetModel(L,db,on=L.date(),damaged=false){
  const month=on.slice(0,7)
  const rs=L.monthly(db,month),s=L.stats(rs),week=lastWeek(L,db,on)
  const budget=budgetState(db.budgets[month]||0,s.out)
  const hidden=damaged||db.privateWidget
  const groups=L.expense.map(c=>({cat:c,n:0}))
  for(const r of rs)if(r.type==='out'){const g=groups.find(x=>x.cat===r.cat);if(g)g.n+=r.sum}
  const top=groups.filter(g=>g.n).sort((a,b)=>b.n-a.n).slice(0,3)
  const fmt=n=>hidden?'••••':L.money(n)
  const todayText=hidden?'今日支出 ••••':week.today===s.out?'今日支出 '+week.days[6].count+' 笔':'今日支出 '+fmt(week.today)
  const budgetLabel=hidden?'本月预算':!budget.cap?'月预算':budget.over?'超出预算':'剩余预算'
  const budgetValue=hidden?'••••':!budget.cap?'去设置':budgetMoney(budget.remaining)
  const today=hidden?[]:rs.filter(r=>r.day===on)
  // 桌面小票只带时间、分类、账户和金额。备注不出现在桌面上。
  const ticketMoney=n=>fmt(n).replace(/\.00$/,'').replace(/(\.\d)0$/,'$1')
  const entries=L.sorted(today).slice(0,10).reverse().map(r=>({
    time:r.time,cat:r.cat,account:r.account,income:r.type==='in',value:ticketMoney(r.sum)
  }))
  return {month,on,week,budget,s,hidden,top,fmt,todayText,budgetLabel,budgetValue,
    recent:entries.slice(-4),entries,ticketMoney,count:today.length,daily:L.stats(today)}
}
function usesReceipt(size,style,dark,transparent=false) {
  if(size==='extra')return true
  return size==='large'&&(style==='receipt'||(style==='auto'&&!dark&&!transparent))
}
const widgetColors=dark=>dark?
  {ink:'#C9D1DF',sub:'#9FAEC4',base:'#34445D',mint:'#60B8D2',accent:'#8AB7E6',bar:'#7894CD',muted:'#566A89',over:'#E58E82'}:
  {ink:'#192D50',sub:'#526A8D',base:'#D3E3F9',mint:'#4888F7',accent:'#2C63CB',bar:'#7CB4FC',muted:'#B9CDE6',over:'#C34638'}
function drawing(model,part,dark=false){
  const {week,budget:b,s,hidden,fmt}=model
  const colors=widgetColors(dark)
  const items=[]
  const a=(key)=>colors[key]
  const label=(v,x,y,w,font,c='ink',align='left',bold=true)=>{
    const str=String(v),units=Array.from(str).reduce((n,ch)=>n+(/[^\x00-\x7f]/.test(ch) ? 1.03 : (ch==='.'||ch===',') ? 0.31 : 0.626),0)
    items.push({kind:'text',text:str,x,y,w,font:Math.min(font,w/Math.max(1,units)),c:a(c),align,bold})
  }
  function arc(x,y,r,thick,ratio,c){
    if(ratio>0)items.push({kind:'arc',x,y,r,thick,ratio,c:a(c)})
  }
  if(part==='week'){
    const w=144,h=90
    label('近7天支出',1,0,60,11,'sub')
    if(!hidden&&week.total!==s.out&&week.total!==week.today)label(fmt(week.total),62,0,81,12,'ink','right')
    if(hidden){
      label('支出已隐藏',0,40,w,13,'sub','center',false)
      return {w,h,items}
    }
    for(let i=0;i<7;i++){
      const d=week.days[i],x=12+i*20,barHeight=d.sum?Math.max(2,50*d.sum/week.peak):0
      if(barHeight)items.push({kind:'bar',x:x-5.6,y:70-barHeight,w:11.2,h:barHeight,c:a(i===6?'accent':'bar')})
      else items.push({kind:'zero',x:x-3,y:68,w:6,h:2,c:a('muted')})
      label(d.tag,x-9,74,18,10.5,i===6?'accent':'sub','center',i===6)
    }
    return {w,h,items}
  }
  const small=part==='small',w=small?136:139,h=small?112:90
  const cy=65,rr=19
  const color=b.over?'over':'accent'
  label('本月支出',0,0,w,11,'sub','left',false)
  label(fmt(s.out),0,15,w,small?21:23)
  arc(25,cy,rr,6,1,'base')
  if(!hidden&&b.cap)arc(25,cy,rr,6,b.filled,b.over?'over':'mint')
  label(hidden?'••':b.pct,8,cy-7,34,11,hidden?'sub':color,'center')
  label(model.budgetLabel,55,cy-18,w-55,11,'sub','left',false)
  label(model.budgetValue,55,cy-1,w-55,15,hidden?'sub':color)
  if(small)label(model.todayText,0,95,w,11.5,'sub','left',false)
  return {w,h,items}
}

// 每一段对应一个可点击区域。Canvas 与应用内预览共用排版和脱敏后的文本。
function receipt(model,title,layout='large',dark=false,clear=false,portraitHeight=546) {
  const w=300,wide=layout==='wide',tall=layout==='tall'
  const back=dark?'#121315':'#E9E6DF',paper=dark?'#222427':'#FFFEFA'
  const ink=dark?'#CBD1DB':'#282C31',muted=dark?'#A7AFBC':'#69717B'
  const dash=dark?'#5E636C':'#B5B8B7'
  const columns=[[]]
  let items
  function section(action,h,label) {
    items=[]
    columns[columns.length-1].push({action,w,h,label,items})
    if(!clear)items.push({kind:'rect',x:0,y:0,w,h,c:paper})
  }
  function teeth(y,h) {
    if(!clear)items.push({kind:'teeth',x:0,y,w,h,c:back})
  }
  function text(str,x,y,width,font,c=ink,align='left',bold=false) {
    const units=Array.from(str).reduce((n,t)=>n+(/[^\x00-\x7F]/.test(t)?1.02:t===' '?0.32:0.61),0)
    items.push({kind:'text',text:str,x,y,w:width,font:Math.min(font,width/Math.max(1,units)),c,align,bold})
  }
  function rule(y) {
    for(let x=18;x<282;x+=6)items.push({kind:'rect',x,y,w:3.4,h:1,c:dash})
  }
  function pair(k,v,y,font=13) {
    text(k,18,y+1,94,font-1,muted)
    text(v,112,y,170,font,ink,'right')
  }
  const {on,hidden,daily,count,ticketMoney:fmt,budgetLabel,budgetValue}=model
  const day=on+'  周'+'日一二三四五六'[new Date(on+'T12:00:00').getDay()]
  const height=tall?Math.max(426,Math.min(700,Math.round(portraitHeight))):324
  const headH=tall?74:58,metaH=tall?82:52,footH=tall?108:84
  section('add',headH,title+'，记一笔')
  teeth(0,4)
  const brand=Array.from(title),oy=tall?8:0
  if(brand.length<=7&&brand.every(t=>/[\u4e00-\u9fffA-Za-z0-9]/.test(t))){
    const step=brand.every(t=>/[A-Za-z0-9]/.test(t))?13:20
    const colors=dark?['#86AEEC','#73C5AC','#E79C74','#BAA5E1','#E6C081']:['#4774C8','#309A83','#D16C47','#7C67B8','#D19035']
    brand.forEach((t,i)=>text(t,140+(i-(brand.length-1)/2)*step,11+oy,20,18,colors[i%colors.length],'center',true))
  } else {
    const name=brand.length>13?brand.slice(0,12).join('')+'…':title
    text(name,61,12+oy,178,17,dark?'#9CBEEE':'#39689F','center',true)
  }
  text('记  账  小  票',60,35+oy,180,10.5,muted,'center')
  text('＋ 记一笔',232,22+oy,54,11,dark?'#A2B5CE':'#61738B','right')
  rule(headH-1)
  section('budget',metaH,day+'，'+budgetLabel+budgetValue+'，调整月预算')
  pair('日期',day,tall?8:6)
  if(tall)pair('本月支出',fmt(model.s.out),33)
  pair(budgetLabel,budgetValue,tall?58:28)
  rule(metaH-1)
  const totals=hidden?'账目已隐藏':'今日支出 '+fmt(daily.out)+'，收入 '+fmt(daily.inc)
  const mainH=height-headH-metaH-(wide?0:footH)
  const listH=mainH-(tall?64:wide?50:38)
  const capacity=tall?Math.min(10,Math.floor((listH-20)/22)):wide?7:4
  const recent=model.entries.slice(-capacity)
  const countLabel=hidden?'今日汇总':count>capacity?'最近 '+capacity+' 笔 · 共 '+count+' 笔':'今日共 '+count+' 笔'
  section('stats',mainH,totals+'，查看统计')
  if(!recent.length){
    text(hidden?'账目已隐藏':'今天还没有记录',18,listH/2-8,264,14,muted,'center')
  } else {
    const top=tall?26:0
    const gap=Math.min(tall?42:wide?34:25,(listH-top-4)/recent.length)
    const start=top+(listH-top-(recent.length-1)*gap-14)/2
    if(tall){
      const headerY=Math.max(8,start-32)
      text('时间',18,headerY,44,11,muted)
      text('分类',71,headerY,36,11,muted)
      text('账户',109,headerY,47,11,muted)
      text('金额',158,headerY,124,11,muted,'right')
    }
    recent.forEach((r,i)=>{
      const y=start+i*gap
      if(tall&&gap>=30&&i)items.push({kind:'rect',x:18,y:y-gap/2+8,w:264,h:.7,c:dark?'#37393D':'#EDEAE3'})
      text(r.time,18,y,44,12,muted)
      text(r.cat,71,y,36,13)
      text(r.account,109,y+1,47,11.5,muted)
      if(r.income)text('收入',156,y+1,27,11,dark?'#83C7B3':'#257960')
      text(r.value,r.income?185:158,y-1,r.income?97:124,14,ink,'right',true)
    })
  }
  rule(listH)
  const offset=listH+(tall?12:wide?10:6)
  text(countLabel,18,offset+6,111,12,muted)
  text('支出 '+fmt(daily.out),133,offset,149,tall?15:13.5,ink,'right',true)
  text('收入 '+fmt(daily.inc),133,offset+(tall?23:16),149,tall?13:11,muted,'right')
  if(wide){
    teeth(mainH,-4)
    columns.push([])
    section('stats',height-footH,'本月支出 '+fmt(model.s.out)+'，查看分类统计')
    teeth(0,4)
    text('本  月  支  出',18,14,264,11,muted,'center')
    text(fmt(model.s.out),18,32,264,22,ink,'center',true)
    rule(68)
    pair('本月收入',fmt(model.s.inc),77)
    pair('本月结余',fmt(model.s.net),100)
    rule(124)
    text('主要支出',18,135,120,12,muted)
    if(hidden||!model.top.length)text(hidden?'账目已隐藏':'本月暂无支出',18,177,264,13,muted,'center')
    else model.top.forEach((g,i)=>pair(g.cat,fmt(g.n),158+25*i))
    rule(height-footH-1)
  }
  const weekLabel='近 7 天支出 '+fmt(model.week.total)
  section('week',footH,weekLabel+'，查看每日明细')
  // 装饰条纹只取日期数字，不包含账目或个人信息。
  const digits=on.replace(/-/g,'')
  let seed=Number(digits)
  for(let x=51;x<248;){
    seed=(seed*48271)%2147483647
    const width=[1,1.2,2,2.6,3.5][seed%5]
    items.push({kind:'rect',x,y:10,w:Math.min(width,249-x),h:tall?40:25,c:ink})
    x+=width+1+(seed%3)*.75
  }
  text(digits.split('').join(' '),50,tall?55:38,200,9.5,muted,'center')
  text('—  '+weekLabel+'  —',18,tall?78:56,264,11.5,muted,'center')
  teeth(footH,-4)
  return {w:wide?608:w,h:height,back,paper,columns}
}
// 快捷指令可用字典或 JSON 文本传入草稿。仅预填，不会自动入账。
function entryOptions(params,shortcut,L) {
  let p=typeof shortcut==='string'&&!shortcut.trim()?null:shortcut
  if(typeof p==='string'){
    try {p=JSON.parse(p)} catch(e){p={amount:p}}
  }
  if(typeof p==='number') p={amount:String(p)}
  if(!p || typeof p!=='object' || Array.isArray(p)) p={}
  const a=Object.assign({},p,params||{})
  const type=a.type==='in'||a.type==='收入'?'in':'out'
  const n=L.cents(a.amount)
  const cat=a.category||a.cat
  return {
    add:a.action==='add'||a.amount!=null||a.note!=null||!!cat,
    type,cat:L.categories(type).includes(cat)?cat:null,
    account:L.accounts.includes(a.account)?a.account:null,
    day:L.dayOK(a.date)?a.date:L.date(),prefilledDay:L.dayOK(a.date),
    note:typeof a.note==='string'?a.note.slice(0,100):'',
    value:n>0?L.amount(n,false).replace(/\.00$/,''):''
  }
}

// 名称只参与显示。存储路径始终固定，改名无需迁移数据。
function cleanName(value) {
  if (typeof value!=='string') return ''
  return Array.from(value.replace(/[\u0000-\u001f\u007f]/g,' ').trim()).slice(0,24).join('')
}
function widgetName(input) {
  if (typeof input!=='string') return ''
  if (!input.trim().startsWith('{')) return cleanName(input)
  try {const o=JSON.parse(input);return cleanName(o.name)||cleanName(o.appName)} catch {return ''}
}
function launchOptions(params,shortcut,widget='',fallback='记账本') {
  const L=Ledger()
  let p=shortcut
  if(typeof p==='string'){
    try {p=JSON.parse(p)}
    catch {
      // 纯金额沿用快捷记账，普通文本可直接作为标题。
      if(p.trim() && !/^[0-9.+\-¥￥{\[]/.test(p.trim())) {
        p={name:p}
        shortcut=p
      }
    }
  }
  const inputs=p&&typeof p==='object'&&!Array.isArray(p)?p:{}
  const a={...inputs,...params}
  const override=cleanName(params?.name)||cleanName(params?.appName)||cleanName(inputs.name)||cleanName(inputs.appName)||widgetName(widget)
  return {...entryOptions(params,shortcut,L),override,fallback,
    scene:['stats','budget','week','calendar','settings','guide'].includes(a.action)?a.action:'',
    month:L.monthOK(a.month)?a.month:''}
}

// Only the active choice and one saved custom palette cross the settings bridge.
function calendarPreference(value) {
  function tone(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const {cool,warm,strength}=v
    const color=c=>typeof c==='string' && /^#[0-9a-fA-F]{6}$/.test(c)
    if(!color(cool)||!color(warm)||!Number.isInteger(strength)||strength<15||strength>100)return null
    return {cool:cool.toUpperCase(),warm:warm.toUpperCase(),strength}
  }
  if (!value || typeof value!=='object' || Array.isArray(value))return null
  const saved=tone(value.saved), a=value.active
  if(value.saved!=null&&!saved)return null
  const active=Number.isInteger(a)&&a>=0&&a<4?a:a==='saved'&&saved?'saved':tone(a)
  return active===null?null:{active,saved}
}

// 模块导出在内嵌页面中省略。
export { Ledger, lastWeek, budgetState, budgetMoney, widgetModel, widgetColors, drawing, receipt, usesReceipt, cleanName, widgetName, launchOptions, calendarPreference }
