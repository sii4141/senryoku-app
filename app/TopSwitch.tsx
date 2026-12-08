export default function TopSwitch({value,change}:{value:boolean;change:(v:boolean)=>void}) {
  return <div role="group" aria-label="合計Ptの集計方法" style={{display:"flex",gap:6,maxWidth:400,margin:"10px 0"}}>
    {[false,true].map(mode => <button key={String(mode)} type="button" aria-pressed={value===mode} onClick={()=>change(mode)}
      style={{flex:1,minHeight:44,borderRadius:10,border:"1px solid #2563eb",fontWeight:700,cursor:"pointer",background:value===mode?"#2563eb":"white",color:value===mode?"white":"#1d4ed8"}}>
      {mode?"TOP認証込み":"通常"}
    </button>)}
  </div>;
}
