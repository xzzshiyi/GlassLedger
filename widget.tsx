import { Canvas, Capsule, Circle, EnvironmentValuesReader, GeometryReader, Group, HStack, Image, Link, Path2D, PathShape, Script, Spacer, Text, useColorScheme, VStack, Widget, ZStack } from "scripting"
import type { CanvasRenderingContext, CanvasSize, Color, EnvironmentValues, LinkProps, WidgetRenderingMode } from "scripting"
import { cleanName, drawing, receipt, usesReceipt, widgetColors, widgetModel, widgetName } from "./ledger"
import { bookStore, DEFAULT_NAME, L, readAppearance, readLargeStyle } from "./book"
import type { Appearance, LargeStyle } from "./book"
import { sampleBook } from "./sample"

type Model = ReturnType<typeof widgetModel>
type Part = "week" | "month" | "small"
type Mark =
  | { kind: "text", x: number, y: number, w: number, text: string, c: string, font: number, bold: boolean, align: "left" | "right" | "center" }
  | { kind: "arc", x: number, y: number, r: number, thick: number, c: string, ratio: number }
  | { kind: "bar" | "zero" | "rect" | "teeth", x: number, y: number, w: number, h: number, c: string }
type Art = {w: number, h: number, items: Mark[]}
type Strip = Art & {action: string, label: string}

// Only an explicitly approved future release may enable either change.
const ENABLE_P2_TYPOGRAPHY = true
const ENABLE_P2_HOST_ADAPTATION = true
const sampleTitle = "\u6837\u4f8b\u8d26\u672c"
const addText = "\u8bb0\u4e00\u7b14"
const appColors = (dark: boolean, strong: boolean) => ({
  ink: dark ? "#F7F7FA" : "#18191D",
  sub: dark ? (strong ? "#DEDEE4" : "#B3B3BB") : (strong ? "#3D4048" : "#62646D"),
  accent: dark ? "#70B4FF" : "#095FC9",
  bar: dark ? "#69B1FF" : "#57A0FC",
  track: dark ? "rgba(255,255,255,0.26)" : "rgba(22,24,35,0.17)",
  muted: dark ? "#777983" : "#A7A9B0",
  warning: dark ? "#FF8B8B" : "#C13944",
  halo: dark ? "rgba(0,0,0,0.75)" : "rgba(255,255,255,0.86)"
})
type Tone = ReturnType<typeof appColors>
type GraphicTheme = { dark: boolean; strong: boolean; revealHost: boolean; rendering: WidgetRenderingMode; typography: boolean; hostAdaptation: boolean }
const visualColors=(dark:boolean,strong:boolean,typography:boolean):Tone=>{
  const fresh=appColors(dark,strong)
  if(typography)return fresh
  const old=widgetColors(dark)
  return {...fresh,ink:old.ink,sub:old.sub,accent:old.accent,bar:old.bar,track:old.base,muted:old.muted,warning:old.over}
}
const receiptAccent = new Set(["#86AEEC","#73C5AC","#E79C74","#BAA5E1","#E6C081","#4774C8","#309A83","#D16C47","#7C67B8","#D19035","#9CBEEE","#39689F","#257960","#83C7B3"])

function markStyle(item: Mark, t: GraphicTheme) {
  const old=widgetColors(t.dark), p=appColors(t.dark,t.strong)
  const source=item.c
  const map: Record<string,string> = {
    [old.ink]:p.ink,[old.sub]:p.sub,[old.accent]:p.accent,[old.bar]:p.bar,
    [old.mint]:p.accent,[old.base]:p.track,[old.muted]:p.muted,[old.over]:p.warning,
    "#282C31":p.ink,"#CBD1DB":p.ink,"#69717B":p.sub,"#A7AFBC":p.sub
  }
  const accent = t.hostAdaptation && ([old.accent,old.mint,old.bar,old.over].includes(source) || receiptAccent.has(source))
  const track = source===old.base || source===old.muted || source==="#5E636C" || source==="#B5B8B7" || source==="#37393D" || source==="#EDEAE3"
  // Accented WidgetKit derives color from the two semantic groups and alpha,
  // not underlying RGB. Keep essential amounts in the default group.
  if(t.hostAdaptation&&t.rendering==="accented"){
    return {color:"white" as Color,accent,opacity:track ? (t.strong ? .55 : .35) : item.kind==="text"&&!item.bold ? .82 : 1}
  }
  return {color:(t.typography?(map[source]??source):source) as Color,accent,opacity:1}
}

// Pure art coordinates are shared with the existing ledger model. Use native
// Text for system font weights/digits, and static shape paths instead of a
// per-frame Canvas callback. Batch receipt rules and barcode rectangles.
function nativeArt(art: Art, width:number, height:number, t:GraphicTheme) {
  const k=Math.min(width/art.w,height/art.h)
  if(!Number.isFinite(k)||k<=0)return <ZStack/>
  const ox=(width-art.w*k)/2,oy=(height-art.h*k)/2
  const px=(x:number)=>ox+x*k,py=(y:number)=>oy+y*k
  type Layer = {path:Path2D;color:Color;accent:boolean;opacity:number}
  const fills=new Map<string,Layer>()
  const graphics:Art|null=t.hostAdaptation?null:{...art,items:art.items.filter(m=>m.kind!=="text").map(m=>({...m,c:String(markStyle(m,t).color)}))}
  const detailed=t.hostAdaptation ? art.items.filter(m=>{
    if(m.kind!=="rect"&&m.kind!=="teeth")return true
    const st=markStyle(m,t)
    const key=st.color+"|"+st.accent+"|"+st.opacity
    let layer=fills.get(key)
    if(!layer){layer={path:new Path2D(),...st};fills.set(key,layer)}
    if(m.kind==="rect"&&m.w>0&&m.h>0){
      layer.path.addRect({x:px(m.x),y:py(m.y),width:m.w*k,height:m.h*k})
    }else if(m.kind==="teeth"){
      layer.path.move({x:px(m.x),y:py(m.y)})
      for(let i=0;i<m.w;i+=8){
        layer.path.addLine({x:px(m.x+i+4),y:py(m.y+m.h)})
        layer.path.addLine({x:px(m.x+Math.min(i+8,m.w)),y:py(m.y)})
      }
      layer.path.closeSubpath()
    }
    return false
  }):art.items.filter(m=>m.kind==="text")
  const p=appColors(t.dark,t.strong)
  const halo=t.hostAdaptation&&t.revealHost&&t.rendering==="fullColor"?{color:p.halo as Color,radius:.6,x:0,y:0}:undefined
  return <ZStack frame={{width,height}}>
    {graphics?<Canvas opaque={false} frame={{width,height}} accessibilityHidden draw={(ctx,size)=>legacyPaint(ctx,size,graphics)}/>:null}
    {Array.from(fills.entries()).map(([key,layer])=><PathShape key={key} path={layer.path}
      fill={layer.color} widgetAccentable={layer.accent} opacity={layer.opacity}
      frame={{width,height}} accessibilityHidden/>)}
    {detailed.map((m,i)=>{
      const st=markStyle(m,t), key=String(i)
      if(m.kind==="text"){
        const w=m.w*k, h=m.font*k*1.25, font=m.font*k
        const align=m.align==="left"?"topLeading":m.align==="right"?"topTrailing":"top"
        const text=<Text font={font} fontWeight={t.typography&&m.bold?"semibold":"regular"}
          fontDesign="default" monospacedDigit={t.typography&&/[0-9\u00a5]/.test(m.text)}
          foregroundStyle={st.color} lineLimit={1} minScaleFactor={.72} allowsTightening
          accessibilityHidden>{m.text}</Text>
        const action=t.typography&&m.text==="\uff0b \u8bb0\u4e00\u7b14"
        return <ZStack key={key} frame={{width:w,height:h,alignment:align}}
          position={{x:px(m.x)+w/2,y:py(m.y)+h/2}} shadow={halo}
          widgetAccentable={st.accent||(t.hostAdaptation&&action)} opacity={st.opacity} accessibilityHidden>
          {action?<HStack spacing={3*k}><Image systemName="plus" font={font} fontWeight="semibold" foregroundStyle={st.color}/><Text font={font} fontWeight="medium" foregroundStyle={st.color} lineLimit={1} minScaleFactor={.72}>{addText}</Text></HStack>:text}
        </ZStack>
      }
      if(m.kind==="arc"){
        const d=2*m.r*k
        return <Circle key={key} trim={{from:0,to:Math.max(0,Math.min(1,m.ratio))}}
          stroke={{shapeStyle:st.color,strokeStyle:{lineWidth:m.thick*k,lineCap:"round"}}}
          frame={{width:d,height:d}} rotationEffect={{degrees:-90,anchor:"center"}}
          position={{x:px(m.x),y:py(m.y)}} opacity={st.opacity}
          widgetAccentable={st.accent} accessibilityHidden/>
      }
      if(m.kind==="bar"||m.kind==="zero"){
        return <Capsule key={key} fill={st.color} frame={{width:m.w*k,height:m.h*k}}
          position={{x:px(m.x+m.w/2),y:py(m.y+m.h/2)}} opacity={st.opacity}
          widgetAccentable={st.accent} accessibilityHidden/>
      }
      return null
    })}
  </ZStack>
}
function ChartArt({art,theme,label}:{art:Art;theme:GraphicTheme;label:string}){
  return <GeometryReader frame={{maxWidth:"infinity",maxHeight:"infinity"}}
    accessibilityElement="ignore" accessibilityLabel={label}>
    {({size})=>nativeArt(art,size.width,size.height,theme)}
  </GeometryReader>
}

type Props = {model:Model;title:string;custom:string;largeDesign:LargeStyle;mode:Appearance;preview:boolean;typography:boolean;hostAdaptation:boolean}
function legacyPaint(ctx: CanvasRenderingContext, size: CanvasSize, art: Art) {
  const scale = Math.min(size.width / art.w, size.height / art.h)
  if (scale <= 0) return
  ctx.save()
  ctx.translate((size.width - art.w * scale) / 2, (size.height - art.h * scale) / 2)
  ctx.scale(scale, scale)
  ctx.lineCap = "round"
  for (const item of art.items) {
    const { x, y, c } = item
    if (item.kind === "text") {
      // Scripting Canvas 接受数值字号，网页中的 CSS font 语法在此不适用。
      ctx.font = item.font
      ctx.fillStyle = c
      ctx.textBaseline = "top"
      ctx.textAlign = item.align
      const offset = item.align === "left" ? 0 : item.align === "right" ? item.w : item.w / 2
      ctx.fillText(item.text, x + offset, y, item.w)
    } else if (item.kind === "rect") {
      ctx.fillStyle = c
      ctx.fillRect(x, y, item.w, item.h)
    } else if (item.kind === "teeth") {
      ctx.fillStyle = c
      ctx.beginPath()
      ctx.moveTo(x, y)
      for (let i = 0; i < item.w; i += 8) {
        ctx.lineTo(i + 4, y + item.h)
        ctx.lineTo(Math.min(i + 8, item.w), y)
      }
      ctx.closePath()
      ctx.fill()
    } else if (item.kind === "arc") {
      ctx.strokeStyle = c
      ctx.lineWidth = item.thick
      ctx.beginPath()
      ctx.arc(x, y, item.r, -Math.PI / 2, Math.PI * (2 * item.ratio - .5))
      ctx.stroke()
    } else {
      ctx.strokeStyle = c
      ctx.lineWidth = Math.min(item.w, item.h)
      const r = ctx.lineWidth / 2
      ctx.beginPath()
      if (item.w > item.h) {
        ctx.moveTo(x + r, y + r)
        ctx.lineTo(x + item.w - r, y + r)
      } else {
        ctx.moveTo(x + r, y + r)
        ctx.lineTo(x + r, y + item.h - r + .01)
      }
      ctx.stroke()
    }
  }
  ctx.restore()
}

// Synthetic comparison views must not launch any script. Production retains
// the original native Link and widgetURL targets, including all action/name values.
function PassiveRegion({children,accessibilityLabel}:LinkProps&{accessibilityLabel?:string}){
  return <Group accessibilityLabel={accessibilityLabel}>{typeof children==="string"?<Text>{children}</Text>:children}</Group>
}

function LegacySummary({ model, title, custom, largeDesign, mode, preview }: Props) {
  const system = useColorScheme()
  const dark = (mode === "system" ? system : mode) === "dark"
  const sm = Widget.family === "systemSmall"
  const lg = Widget.family === "systemLarge"
  const extra = Widget.family === "systemExtraLarge" || Widget.family === "systemExtraLargePortrait"
  const clear = Widget.isTransparentMode || Widget.isBlurMode || Widget.isTransparentBackground
  const bg = dark ? "#000000" : "#FFFFFF"
  const palette = widgetColors(dark)
  const ink = palette.ink as Color
  const accent = palette.accent as Color
  const RegionLink=preview?PassiveRegion:Link
  const url = (action: string) => preview?"":Script.createRunURLScheme(Script.name, custom ? { action, name: custom } : { action })
  if (usesReceipt(extra ? "extra" : lg ? "large" : "", largeDesign, dark, clear)) {
    const layout = Widget.family === "systemExtraLargePortrait" ? "tall" : extra ? "wide" : "large"
    const size = Widget.displaySize
    const height = size?.width && size?.height ? size.height * 332 / size.width - 32 : 546
    const ticket = receipt(model, title, layout, dark, !!clear, height)
    return <GeometryReader widgetURL={preview?undefined:url("home")} allowsHitTesting={preview?false:undefined} widgetBackground={clear ? "clear" : ticket.back as Color}>
      {({size}) => {
        const k = Math.min(size.width / (ticket.w+32), size.height / (ticket.h+32))
        return <HStack spacing={8*k} frame={{width:size.width, height:size.height}}>
          {(ticket.columns as Strip[][]).map((column,n)=>
            <VStack key={n} spacing={0} background={clear ? "clear" : ticket.paper as Color}>
              {column.map(strip =>
                <RegionLink key={strip.action} url={url(strip.action)} accessibilityLabel={strip.label}>
                  <Canvas opaque={false} frame={{width:strip.w*k,height:strip.h*k}}
                    draw={(ctx,size)=>legacyPaint(ctx,size,strip)}/>
                </RegionLink>)}
            </VStack>)}
        </HStack>
      }}
    </GeometryReader>
  }
  const chart = (part: Part) => {
    const art = drawing(model, part, dark) as Art
    const label = art.items.map(i=>i.kind==="text"?i.text:"").filter(Boolean).join("，")
    return <Canvas opaque={false} draw={(ctx, size) => legacyPaint(ctx, size, art)}
      accessibilityLabel={label} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
  }
  const add = <Text foregroundStyle={dark ? "#A2B5CE" : "#47658A"} font={11} lineLimit={1}
    padding={{ horizontal: 7, vertical: 4 }}
    background={{style: dark ? "rgba(142,180,229,0.14)" : "rgba(58,116,200,0.09)", shape:"capsule"}}>＋ 记一笔</Text>
  return (
    <VStack alignment="leading" spacing={sm ? 4 : 8} padding={sm ? 12 : 16}
      widgetURL={preview?undefined:url(sm ? "add" : "home")} allowsHitTesting={preview?false:undefined} widgetBackground={clear ? "clear" : bg} foregroundStyle={ink}>
      <HStack spacing={8}>
        <Text font={14} bold lineLimit={1} minScaleFactor={0.7}>{title}</Text>
        <Spacer minLength={0}/>
        {!sm && <Text foregroundStyle={palette.sub as Color} font={11} lineLimit={1} minScaleFactor={0.65}>{model.todayText}</Text>}
        {sm ? add : <RegionLink url={url("add")}>{add}</RegionLink>}
      </HStack>
      {sm ? chart("small") :
        <HStack spacing={12} frame={{ maxHeight: lg ? 112 : "infinity" }}>
          <RegionLink url={url("budget")}>{chart("month")}</RegionLink>
          <RegionLink url={url("week")}>{chart("week")}</RegionLink>
        </HStack>}
      {lg && <RegionLink url={url("stats")}>
        <VStack alignment="leading" spacing={8} frame={{ maxWidth:"infinity", maxHeight:"infinity" }}>
          <HStack>
            <Text font={12} lineLimit={1} minScaleFactor={0.6}>收入 {model.fmt(model.s.inc)}</Text>
            <Spacer />
            <Text font={12} lineLimit={1} minScaleFactor={0.6}>结余 {model.fmt(model.s.net)}</Text>
          </HStack>
          <HStack><Text font={14} bold>支出分类</Text><Spacer/><Text font={12} foregroundStyle={accent}>查看统计 ›</Text></HStack>
          {model.hidden || !model.top.length ? <Text font={13}>{model.hidden ? "账目已隐藏" : "本月暂无支出"}</Text> :
            model.top.map((item: { cat: string, n: number }) => <HStack key={item.cat}>
              <Text font={13}>{item.cat}</Text>
              <Text font={11} foregroundStyle={accent}>{(100 * item.n / model.s.out).toFixed(1)}%</Text>
              <Spacer />
              <Text font={13} bold>{model.fmt(item.n)}</Text>
            </HStack>)}
        </VStack>
      </RegionLink>}
    </VStack>
  )
}


function Summary(props:Props){
  if(!props.typography&&!props.hostAdaptation)return <LegacySummary {...props}/>
  return <EnvironmentValuesReader keys={["colorScheme","colorSchemeContrast","widgetRenderingMode"]}>
    {env=><SummaryBody {...props} env={env}/>}
  </EnvironmentValuesReader>
}
function SummaryBody({model,title,custom,largeDesign,mode,preview,typography,hostAdaptation,env}:Props&{env:EnvironmentValues}){
  const dark=(mode==="system"?env.colorScheme:mode)==="dark"
  const sm=Widget.family==="systemSmall"
  const lg=Widget.family==="systemLarge"
  const extra=Widget.family==="systemExtraLarge"||Widget.family==="systemExtraLargePortrait"
  const transparent=Widget.isTransparentMode||Widget.isBlurMode||Widget.isTransparentBackground
  const rendering=env.widgetRenderingMode??"fullColor"
  const revealHost=!!transparent||(hostAdaptation&&rendering!=="fullColor")
  const strong=env.colorSchemeContrast==="increased"
  const theme:GraphicTheme={dark,strong,revealHost,rendering,typography,hostAdaptation}
  const p=visualColors(dark,strong,typography)
  const bg=dark?"#000000":"#FFFFFF"
  const ink=p.ink as Color,accent=p.accent as Color
  const halo=hostAdaptation&&revealHost&&rendering==="fullColor"?{color:p.halo as Color,radius:.6,x:0,y:0}:undefined
  const RegionLink=preview?PassiveRegion:Link
  const url=(action:string)=>preview?"":Script.createRunURLScheme(Script.name,custom?{action,name:custom}:{action})
  // Host rendering changes the surface, not the user's chosen receipt/chart design.
  if(usesReceipt(extra?"extra":lg?"large":"",largeDesign,dark,!!transparent)){
    const layout=Widget.family==="systemExtraLargePortrait"?"tall":extra?"wide":"large"
    const size=Widget.displaySize
    const height=size?.width&&size?.height?size.height*332/size.width-32:546
    const ticket=receipt(model,title,layout,dark,revealHost,height)
    return <GeometryReader widgetURL={preview?undefined:url("home")} allowsHitTesting={preview?false:undefined} widgetBackground={revealHost?undefined:ticket.back as Color}>
      {({size})=>{
        const k=Math.min(size.width/(ticket.w+32),size.height/(ticket.h+32))
        return <HStack spacing={8*k} frame={{width:size.width,height:size.height}}>
          {(ticket.columns as Strip[][]).map((column,n)=>
            <VStack key={String(n)} spacing={0}>
              {column.map(strip=>
                <RegionLink key={strip.action+":"+strip.h} url={url(strip.action)} accessibilityLabel={strip.label}>
                  {nativeArt(strip,strip.w*k,strip.h*k,theme)}
                </RegionLink>)}
            </VStack>)}
        </HStack>
      }}
    </GeometryReader>
  }
  const chart=(part:Part)=>{
    const art=drawing(model,part,dark) as Art
    const label=art.items.map(i=>i.kind==="text"?i.text:"").filter(Boolean).join("\uff0c")
    return <ChartArt art={art} theme={theme} label={label}/>
  }
  const add=<HStack spacing={3} foregroundStyle={typography?accent:dark?"#A2B5CE":"#47658A"}
    widgetAccentable={hostAdaptation} shadow={halo} padding={{horizontal:7,vertical:4}}
    background={hostAdaptation&&revealHost?undefined:{style:dark?"rgba(112,180,255,0.14)":"rgba(9,95,201,0.09)",shape:"capsule"}}>
      {typography?<Image systemName="plus" font={11} fontWeight="semibold"/>:null}
      <Text font={11} fontWeight={typography?"medium":"regular"} lineLimit={1}>{typography?addText:"\uff0b "+addText}</Text>
    </HStack>
  return <VStack alignment="leading" spacing={sm?4:8} padding={sm?12:16}
    widgetURL={preview?undefined:url(sm?"add":"home")} allowsHitTesting={preview?false:undefined} widgetBackground={revealHost?undefined:bg} foregroundStyle={ink}>
    <HStack spacing={8} shadow={halo}>
      <HStack spacing={4}>
        {!sm&&typography&&<Image systemName="wallet.bifold" font={13} fontWeight="medium" foregroundStyle={accent} widgetAccentable={hostAdaptation}/>}
        <Text font={14} fontWeight={typography?"semibold":"bold"} lineLimit={1} minScaleFactor={.7}>{title}</Text>
      </HStack>
      <Spacer minLength={0}/>
      {!sm&&<Text foregroundStyle={p.sub as Color} font={11} monospacedDigit={typography} lineLimit={1} minScaleFactor={.65}>{model.todayText}</Text>}
      {sm?add:<RegionLink url={url("add")}>{add}</RegionLink>}
    </HStack>
    {sm?chart("small"):
      <HStack spacing={12} frame={{maxHeight:lg?112:"infinity"}}>
        <RegionLink url={url("budget")}>{chart("month")}</RegionLink>
        <RegionLink url={url("week")}>{chart("week")}</RegionLink>
      </HStack>}
    {lg&&<RegionLink url={url("stats")}>
      <VStack alignment="leading" spacing={8} frame={{maxWidth:"infinity",maxHeight:"infinity"}} shadow={halo}>
        <HStack>
          <Text font={12} monospacedDigit={typography} lineLimit={1} minScaleFactor={.6}>{"\u6536\u5165 "+model.fmt(model.s.inc)}</Text>
          <Spacer/>
          <Text font={12} monospacedDigit={typography} lineLimit={1} minScaleFactor={.6}>{"\u7ed3\u4f59 "+model.fmt(model.s.net)}</Text>
        </HStack>
        <HStack>
          <Text font={14} fontWeight={typography?"semibold":"bold"}>{"\u652f\u51fa\u5206\u7c7b"}</Text><Spacer/>
          <HStack spacing={3} foregroundStyle={accent} widgetAccentable={hostAdaptation}>
            <Text font={12}>{typography?"\u67e5\u770b\u7edf\u8ba1":"\u67e5\u770b\u7edf\u8ba1 \u203a"}</Text>
            {typography?<Image systemName="chevron.right" font={10} fontWeight="medium"/>:null}
          </HStack>
        </HStack>
        {model.hidden||!model.top.length?<Text font={13}>{model.hidden?"\u8d26\u76ee\u5df2\u9690\u85cf":"\u672c\u6708\u6682\u65e0\u652f\u51fa"}</Text>:
          model.top.map((item:{cat:string,n:number})=><HStack key={item.cat}>
            <Text font={13}>{item.cat}</Text>
            <Text font={11} foregroundStyle={accent} monospacedDigit={typography} widgetAccentable={hostAdaptation}>{(100*item.n/model.s.out).toFixed(1)}%</Text>
            <Spacer/>
            <Text font={13} fontWeight={typography?"semibold":"bold"} monospacedDigit={typography}>{model.fmt(item.n)}</Text>
          </HStack>)}
      </VStack>
    </RegionLink>}
  </VStack>
}

let samplePreview=false
function render(){
  const param=Widget.parameter||""
  const custom=widgetName(param)
  let config:any={}
  if(param.trim().startsWith("{")){
    try{config=JSON.parse(param)||{}}catch{}
  }
  samplePreview=config.preview==="sample"||config.preview==="empty"
  const style:LargeStyle=config.style==="receipt"||config.style==="chart"||config.style==="auto"?
    config.style:samplePreview?"auto":readLargeStyle()
  const appearance:Appearance=samplePreview?
    (config.appearance==="light"||config.appearance==="dark"?config.appearance:"system"):readAppearance()
  const state=samplePreview?{db:config.preview==="empty"?L.fresh():sampleBook(L),damaged:false}:bookStore().read()
  const model=widgetModel(L,state.db,L.date(),state.damaged)
  const title=samplePreview?custom||sampleTitle:state.damaged?"\u8bf7\u6838\u5bf9\u8d26\u672c":custom||cleanName(state.db.displayName)||DEFAULT_NAME
  // Independent opt-in comparison controls are read only for a synthetic widget.
  // The two defaults below are candidate choices, not a live project update.
  const typography=samplePreview?config.p2Typography!==false:ENABLE_P2_TYPOGRAPHY
  const hostAdaptation=samplePreview?config.p2Host!==false:ENABLE_P2_HOST_ADAPTATION
  return <Summary title={title} custom={custom} model={model} largeDesign={style} mode={appearance} preview={samplePreview}
    typography={typography} hostAdaptation={hostAdaptation}/>
}
try{
  Widget.present(render(),{policy:"after",date:new Date(Date.now()+30*60000)})
}catch{
  Widget.present(<Text widgetURL={samplePreview?undefined:Script.createRunURLScheme(Script.name)} allowsHitTesting={samplePreview?false:undefined}>{samplePreview?"\u6837\u4f8b\u9884\u89c8\u5931\u8d25":"\u8bf7\u89e3\u9501\u540e\u6253\u5f00\u8d26\u672c\u68c0\u67e5"}</Text>)
}

