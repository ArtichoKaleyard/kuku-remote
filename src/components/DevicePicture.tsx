import { useId } from "react";
import { Terminal } from "lucide-react";
import { isBrowserMarker, isHandheldMarker, markerLabels, type DeviceMarker } from "../utils/deviceMarker";
import { DeviceSymbol } from "./DeviceGlyph";

type Frame = { x: number; y: number; w: number; h: number; r: number };

function screenFrame(marker: DeviceMarker): Frame {
  if (isBrowserMarker(marker)) return { x: 40, y: 45, w: 280, h: 149, r: 5 };
  if (marker === "ipados") return { x: 107, y: 11, w: 146, h: 196, r: 9 };
  if (isHandheldMarker(marker)) return { x: 135, y: 7, w: 90, h: 204, r: 13 };
  if (marker === "linux") return { x: 53, y: 27, w: 254, h: 155, r: 6 };
  if (marker === "macos") return { x: 47, y: 15, w: 266, h: 144, r: 4 };
  if (marker === "unknown" || marker === "harmony") return { x: 53, y: 28, w: 254, h: 162, r: 9 };
  return { x: 47, y: 19, w: 266, h: 152, r: 4 };
}

function FrameArt({ marker, frame }: { marker: DeviceMarker; frame: Frame }) {
  const { x, y, w, h, r } = frame;
  if (isBrowserMarker(marker)) return <>
    <rect x="35" y="19" width="290" height="180" rx="11" fill="#d4d4d4" stroke="#737373"/>
    <path d="M41 44h278" stroke="#a3a3a3"/>
    <g stroke="#525252" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="m51 29-3.5 3.5L51 36m9-7 3.5 3.5L60 36M304 30h8m-8 5h8"/>
    </g>
    <rect x="77" y="26" width="213" height="13" rx="6.5" fill="#fafafa" stroke="#a3a3a3"/>
    <circle cx="85" cy="32.5" r="2" fill="#737373"/>
  </>;
  if (marker === "linux") return <>
    <rect x="46" y="19" width="268" height="170" rx="11" fill="#171717" stroke="#737373"/>
    <circle cx="180" cy="23" r="1.5" fill="#737373"/>
    <path d="M23 188h314q-4 11-17 11H40q-13 0-17-11Z" fill="#d4d4d4" stroke="#525252"/>
    <path d="M153 188h54q-1 5-6 5h-42q-5 0-6-5Z" fill="#a3a3a3"/>
  </>;
  if (marker === "macos") return <>
    <path d="M167 174h26l4 23 15 6h-64l15-6Z" fill="#d4d4d4" stroke="#525252"/>
    <path d="M166 179h28l1 6h-30Z" fill="#a3a3a3"/>
    <rect x="40" y="8" width="280" height="171" rx="10" fill="#e5e5e5" stroke="#737373"/>
    <path d="M40.5 162h279v7q0 9.5-9.5 9.5H50q-9.5 0-9.5-9.5Z" fill="#bdbdbd"/>
    <circle cx="180" cy="11.5" r="1.3" fill="#737373"/>
  </>;
  const plain = marker === "unknown" || marker === "harmony";
  if (isHandheldMarker(marker) || plain) return (
    <rect x={x-5} y={y-5} width={w+10} height={h+10} rx={r+5}
      fill={plain ? "#a3a3a3" : "#171717"} stroke="#737373" strokeWidth="1.6"/>
  );
  return <>
    <path d="M162 171H198L201 202H159Z" fill="#d4d4d4" stroke="#525252"/>
    <path d="M162 176H198L199 185H161Z" fill="#737373"/>
    <rect x="136" y="201" width="88" height="4" rx="2" fill="#a3a3a3" stroke="#525252" />
    <rect x="40" y="12" width="280" height="166" rx="10" fill="#171717" stroke="#737373" strokeWidth="1.6"/>
  </>;
}

/** A deterministic illustration, never a fake live thumbnail. */
export function DevicePicture({ image, marker, terminal, label }: {
  image?: string; marker: DeviceMarker; terminal: boolean; label: string;
}) {
  const id = useId();
  if (image) return <img alt={label} src={image} className="max-h-full max-w-full rounded-sm object-contain" />;
  const picture = terminal ? "server" : marker;
  const frame = screenFrame(picture);
  const { x, y, w, h, r } = frame;
  const size = isHandheldMarker(picture) ? 23 : 33;
  const caption = marker === "unknown" ? label : label + " · " + markerLabels[marker];
  return <svg viewBox="0 0 360 218" role="img" aria-label={caption} data-device-picture={picture}
    className="ku-picture size-auto" fill="none">
    <defs>
      <clipPath id={id}><rect x={x} y={y} width={w} height={h} rx={r}/></clipPath>
      <pattern id={id+"-pattern"} patternUnits="userSpaceOnUse" width="4" height="4">
        <path stroke="#202020" strokeWidth=".7" d="M0 0L4 4" />
      </pattern>
    </defs>
    <FrameArt marker={picture} frame={frame}/>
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
        <g transform={"translate(180 " + (y + h/2) + ") scale(" + size/24 + ")"} color="#171717">
          <circle r="19" fill="#fafafa" fillOpacity=".94" stroke="#a3a3a3" strokeWidth=".7"/>
          <g transform="translate(-12 -12)"><DeviceSymbol marker={picture}/></g>
        </g>
      </>}
    </g>
    {picture === "ios" && <rect x="169" y="11" width="22" height="5" rx="3" fill="#171717"/>}
    {(picture === "android" || picture === "harmonyPhone") && <circle cx="180" cy="13" r="2.4" fill="#171717"/>}
  </svg>;
}
