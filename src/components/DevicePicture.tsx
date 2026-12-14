import { useId } from "react";
import { Terminal } from "lucide-react";

/** A deterministic illustration, never a fake live thumbnail. */
export function DevicePicture({ image, phone, terminal, label }: {
  image?: string; phone: boolean; terminal: boolean; label: string;
}) {
  const id = useId();
  if (image) return <img alt={label} src={image} className="max-h-full max-w-full rounded-sm object-contain" />;
  return <svg viewBox="0 0 360 218" role="img" aria-label={label} className="ku-picture size-auto" fill="none">
    <defs>
      <clipPath id={id}><rect x={phone?135:47} y={phone?7:19}
        width={phone?90:266} height={phone?204:152} rx={phone?13:4}/></clipPath>
      <pattern id={id+"-pattern"} patternUnits="userSpaceOnUse" width="4" height="4">
        <path stroke="#202020" strokeWidth=".7" d="M0 0L4 4" />
      </pattern>
    </defs>
    {!phone && <>
      <path d="M162 171H198L201 202H159Z" fill="#d4d4d4" stroke="#525252"/>
      <path d="M162 176H198L199 185H161Z" fill="#737373"/>
      <rect x="136" y="201" width="88" height="4" rx="2" fill="#a3a3a3" stroke="#525252" />
    </>}
    <rect x={phone?130:40} y={phone?2:12} width={phone?100:280} height={phone?214:166}
      fill="#171717" rx={phone?18:10} stroke="#737373" strokeWidth="1.6"/>
    <g clipPath={"url(#"+id+")"}>
      <path fill={terminal?"#262626":"#e9e9e9"} d="M0 0h360v218H0z"/>
      {terminal ? <Terminal x="69" y="37" width="32" height="32" stroke="#fafafa"/> : <>
        <path fill="#d4d4d4" d="M-22 110 Q28 5 133 68 T310 31 L360 0V220H-22Z" />
        <path fill="#a3a3a3" d="M-2 85 Q54 149 137 102 T310 62 Q355 60 373 63 V225H0Z" />
        <path fill="#525252" d="M0 37 Q38 50 136 121 T330 53 L360 99V225H0Z"/>
        <path fill="#171717" d="M0 116 C101 153 163 174 234 112 S350 69 380 65 V225H0Z"/>
        <path fill={"url(#"+id+"-pattern)"} opacity=".26" d="M0 0h360v220H0z"/>
        {Array.from({length:16},(_,i)=><path key={i} transform={"translate(0 "+(i*3.6)+")"} stroke="white"
          strokeOpacity=".28" strokeWidth=".65" d="M45 57 C141 57 136 190 248 115 S357 45 377 40" />)}
      </>}
    </g>
    {phone && <rect x="169" y="11" width="22" height="5" rx="3" fill="#171717"/>}
  </svg>;
}
