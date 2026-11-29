import { Maximize2 } from "lucide-react";
import { useStore } from "../store/useStore";

/**
 * Pulsante «Vista d'insieme» sulla scena (collaudo 21/11, punto 6.2): riporta la visuale
 * al centro della casa alla distanza iniziale, come il tasto H/Home. L'agente resta selezionato.
 */
export function HomeViewButton() {
  const requestHomeView = useStore((s) => s.requestHomeView);
  return (
    <button
      onClick={requestHomeView}
      aria-label="Vista d'insieme"
      title="Vista d'insieme (H)"
      className="absolute right-[84px] top-3 flex h-7 w-7 items-center justify-center rounded-full border border-slate-300/60 bg-white/80 text-slate-600 shadow-xs backdrop-blur-sm transition-colors hover:bg-white"
    >
      <Maximize2 size={14} />
    </button>
  );
}
