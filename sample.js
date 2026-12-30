// 仅供显式预览使用。日期按设备的本地日历生成，预览不访问账本。
export function sampleBook(L) {
  const db=L.fresh(), week=[12500,6200,17900,9800,3800,14100,8650]
  const today=new Date(), m=L.date(today).slice(0,7)
  function push(days,time,cat,n,note,account='微信',type='out'){
    const d=new Date(today)
    d.setDate(d.getDate()-days)
    db.rows.push({id:'demo_'+db.rows.length,type,day:L.date(d),time,cat,sum:n,note,account})
  }
  push(0,'18:32','餐饮',4850,'晚餐')
  push(0,'13:15','咖啡',2600,'冰拿铁','支付宝')
  push(0,'08:20','交通',1200,'地铁','支付宝')
  for(let i=1;i<7;i++)push(i,'12:30',['','购物','居家','餐饮','娱乐','学习','交通'][i],week[6-i],'')
  push(Math.max(0,today.getDate()-1),'08:00','工资',860000,'本月工资','银行卡','in')
  // Calendar examples stay in this month. Never create future transactions.
  const dom=today.getDate()
  for(const [d,cat,n] of [[8,'奖金',8000],[12,'兼职',36000],[15,'理财',12655],[18,'红包',20000],[26,'其他',3000]]){
    if(d<=dom)push(dom-d,'09:00',cat,n,'','银行卡','in')
  }
  for(const [d,n] of [[3,3790],[5,9880],[6,10700],[10,7325],[11,14800],[12,3270],[15,24500],[17,11900],[18,7400],[20,5200],[22,9150]]){
    if(d<dom-6)push(dom-d,'12:00',d%2?'餐饮':'交通',n,'')
  }
  const rest=238650-L.stats(L.monthly(db,m)).out
  push(Math.max(0,today.getDate()-1),'07:31','居家',rest,'房租与水电','银行卡')
  db.budgets[m]=400000
  return db
}

