import { useEffect, useMemo, useRef, useState } from "react";
import { knownPlacements } from "../scene/roomSigns";
import {
  Bell,
  BookOpen,
  Bot,
  Boxes,
  ClipboardList,
  Clock,
  Coffee,
  Compass,
  Film,
  History,
  ListTodo,
  MessageSquare,
  Maximize2,
  MapPin,
  MousePointer2,
  Paintbrush,
  Plus,
  RotateCcw,
  Send,
  Server,
  Settings,
  Sprout,
  SunMoon,
  Trash2,
  ShieldCheck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useStore, useHouse } from "../store/useStore";
import { AGENT_COLORS, type EnvironmentName } from "../types";
import { ROOM_THEMES } from "../lib/roomThemes";
import { OFFICE_ARRANGEMENTS } from "../lib/officeLayout";
import { placedCount } from "../lib/furnitureLayout";
import { coffeeBreak, officeClockChime } from "../lib/interactions";
import { assignRemote } from "../lib/backend";
import { metaRepo } from "../lib/metaAgent";
import { hasUnfilledPlaceholders } from "../lib/validation";
import { titleCase } from "../lib/utils";
import { canAssign } from "../lib/roleUi";
import { useAssignBlock } from "../lib/assignGate";

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  keywords?: string;
  run: () => void;
}

/** Italian names for the agent palette colors (shown in the command list). */
const COLOR_IT: Record<string, string> = {
  blue: "blu",
  green: "verde",
  orange: "arancione",
  purple: "viola",
  red: "rosso",
  yellow: "giallo",
};

export function CommandPalette() {
  const open = useStore((s) => s.commandOpen);
  const setOpen = useStore((s) => s.setCommandOpen);
  const agents = useStore((s) => s.agents);
  const selectedAgentId = useStore((s) => s.selectedAgentId);
  // Un viewer guarda soltanto: i comandi che cambiano il mondo condiviso (agenti, zone,
  // caffè, reset, task) non gli vanno offerti — il server li rifiuterebbe comunque.
  const canEdit = canAssign(useStore((s) => s.viewerRole));

  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const zones = useHouse().zones;
  const commands = useMemo<Command[]>(() => {
    const s = useStore.getState();
    const sel = agents.find((a) => a.id === selectedAgentId);
    const list: Command[] = [];

    if (canEdit) list.push({ id: "add", label: "Crea nuovo agente", icon: Plus, keywords: "create add new crea aggiungi nuovo", run: () => s.openNewAgent() });
    if (canEdit) for (const c of AGENT_COLORS) {
      list.push({
        id: `add-${c}`,
        label: `Crea agente ${COLOR_IT[c] ?? c}`,
        icon: Plus,
        keywords: `create crea ${c} ${COLOR_IT[c] ?? ""}`,
        run: () => s.openNewAgent(c),
      });
    }

    for (const a of agents) {
      list.push({
        id: `sel-${a.id}`,
        label: `Seleziona ${a.name}`,
        hint: a.role,
        icon: MousePointer2,
        keywords: "select focus agent seleziona",
        run: () => s.selectAgent(a.id),
      });
    }

    if (sel && canEdit) {
      for (const z of zones) {
        list.push({
          id: `zone-${z.id}`,
          label: `Invia ${sel.name} → ${z.label}`,
          hint: z.sublabel,
          icon: MapPin,
          keywords: "dispatch move send zone invia sposta zona",
          run: () => s.sendToZone(sel.id, z.id),
        });
      }
    }

    (["dev", "staging", "prod"] as EnvironmentName[]).forEach((e) => {
      list.push({
        id: `env-${e}`,
        label: `Cambia ambiente → ${e}`,
        icon: Server,
        keywords: "environment env deploy ambiente",
        run: () => s.setEnvironment(e),
      });
    });

    list.push({ id: "cad", label: "Apri CAD spaziale · Zone", icon: Boxes, keywords: "zones cad layout zone", run: () => s.setActivity("cad") });
    list.push({ id: "focus", label: "Modalità focus (mostra/nascondi pannelli)", icon: Maximize2, keywords: "focus zen panels hide pannelli", run: () => s.toggleFocus() });
    list.push({ id: "garden", label: "Apri Commit Garden", icon: Sprout, keywords: "garden plant commit grow giardino", run: () => s.setGardenOpen(true) });
    list.push({ id: "tour", label: "Avvia tour dell'interfaccia", icon: Compass, keywords: "tour guida interfaccia onboarding aiuto help giro", run: () => s.setTourOpen(true) });

    // Quick navigation to feature panels (routine/reazioni, replay, diario…).
    list.push({ id: "livesim", label: "Apri Live Sim · Routine, reazioni a catena e tavoli", icon: Clock, keywords: "live sim routine trigger temporali reazioni catena chain automazione tavoli collaborazione playbook protocolli staffetta", run: () => s.setBottomTab("livesim") });
    list.push({ id: "replay", label: "Apri Replay cinematografico", icon: Film, keywords: "replay clip timeline rivedi cinematografico", run: () => s.setBottomTab("replay") });
    list.push({ id: "diario", label: "Apri Diario del mondo", icon: BookOpen, keywords: "diario diary racconto world narrazione", run: () => s.setBottomTab("diario") });
    list.push({ id: "chat", label: "Apri Chat di workspace", icon: MessageSquare, keywords: "chat messaggi workspace condiviso presence parla", run: () => s.setBottomTab("chat") });
    list.push({ id: "history", label: "Apri Cronologia task", icon: History, keywords: "history cronologia storico task", run: () => s.setBottomTab("history") });
    list.push({ id: "tasks", label: "Apri elenco Task", icon: ListTodo, keywords: "tasks task elenco lavori", run: () => s.setBottomTab("tasks") });
    list.push({ id: "review", label: "Apri il Reparto revisioni", icon: ShieldCheck, keywords: "revisioni review merge push conferma pr branch principale main approva", run: () => s.openReview(null) });
    list.push({ id: "settings", label: "Apri Impostazioni", icon: Settings, keywords: "settings impostazioni chiavi keys runtime config account github aspetto tema utenti", run: () => s.setSettingsOpen(true) });
    list.push({ id: "theme", label: `Tema: passa a ${s.theme === "dark" ? "chiaro" : "scuro"}`, icon: SunMoon, keywords: "theme tema chiaro scuro dark light", run: () => s.toggleTheme() });
    for (const rt of ROOM_THEMES) {
      list.push({
        id: `room-${rt.id}`,
        label: `Stanza: ${rt.emoji} ${rt.name}${s.roomTheme === rt.id ? " ✓" : ""}`,
        icon: Paintbrush,
        keywords: `stanza room tema colore pareti pavimento ${rt.name} ${rt.id}`,
        run: () => s.setRoomTheme(rt.id),
      });
    }
    for (const arr of OFFICE_ARRANGEMENTS) {
      list.push({
        id: `office-${arr.id}`,
        label: `Salotto: ${arr.emoji} ${arr.label}${s.officeLayout === arr.id ? " ✓" : ""}`,
        icon: Paintbrush,
        keywords: `salotto mobili disposizione layout divano ufficio ${arr.label} ${arr.id}`,
        run: () => s.setOfficeLayout(arr.id),
      });
    }
    list.push({
      id: "room-edit",
      label: `Riordina la stanza: ${s.roomEditMode ? "esci" : "trascina i mobili"}`,
      icon: Paintbrush,
      keywords: "riordina sposta mobili drag trascina arreda ufficio personalizza modalità",
      run: () => {
        const next = !s.roomEditMode;
        s.setRoomEditMode(next);
        s.pushToast("INFO", next ? "Modalità riordino: trascina i mobili con l'anello arancione" : "Riordino terminato");
      },
    });
    if (placedCount(knownPlacements(s.furniturePlacements)) > 0) {
      list.push({
        id: "room-reset",
        label: "Reset mobili: rimetti tutto a posto",
        icon: Paintbrush,
        keywords: "reset mobili ripristina posizione originale annulla riordino",
        run: () => {
          s.resetFurniture();
          s.pushToast("INFO", "Mobili riportati alla disposizione originale");
        },
      });
    }
    list.push({ id: "meta", label: `Meta-agente proattivo: ${s.metaProactive ? "disattiva" : "attiva"}`, icon: Bot, keywords: "meta proattivo autonomo toggle", run: () => s.setMetaProactive(!s.metaProactive) });
    list.push({ id: "webhook", label: `Risposta ai webhook GitHub: ${s.webhookAutoAssign ? "disattiva" : "attiva"}`, icon: Bell, keywords: "webhook github ci wake toggle", run: () => s.setWebhookAutoAssign(!s.webhookAutoAssign) });
    list.push({ id: "notify", label: `Notifiche desktop: ${s.desktopNotifications ? "disattiva" : "attiva"}`, icon: Bell, keywords: "notifiche desktop avvisi sistema notification permesso toggle", run: () => {
      const next = !s.desktopNotifications;
      if (next && typeof Notification !== "undefined" && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
      }
      s.setDesktopNotifications(next);
      s.pushToast("INFO", next ? "Notifiche desktop attive (solo a scheda in secondo piano)" : "Notifiche desktop disattivate");
    } });

    // Interazioni della stanza, raggiungibili anche senza cliccare l'hotspot 3D.
    if (canEdit) list.push({ id: "coffee", label: "Pausa caffè per tutti", icon: Coffee, keywords: "caffè coffee pausa energia sazia bisogni fame", run: () => {
      const r = coffeeBreak(s.agents);
      r.fedIds.forEach((id) => s.feedAgent(id, r.amount));
      s.pushToast("SUCCESS", r.message);
    } });
    list.push({ id: "clock", label: "Che ore sono in ufficio?", icon: Clock, keywords: "orologio ora tempo clock giornata", run: () => s.pushToast("INFO", officeClockChime()) });

    list.push({ id: "clear", label: "Svuota log eventi", icon: Trash2, keywords: "log clear svuota", run: () => s.clearEvents() });
    if (canEdit) list.push({ id: "reset", label: "Reimposta l'area di lavoro", icon: RotateCcw, keywords: "reset restore reimposta", run: () => s.resetWorld() });

    return list;
  }, [agents, selectedAgentId, canEdit, zones]);

  const block = useAssignBlock();
  const quickAssign = useMemo<Command | null>(() => {
    const q = query.trim();
    if (!q) return null;
    if (hasUnfilledPlaceholders(q)) return null; // don't assign an unfilled template
    const sel = agents.find((a) => a.id === selectedAgentId);
    if (!sel || !canEdit) return null;
    const backendOnline = useStore.getState().backendOnline;
    if (!backendOnline) return null;
    if (block) {
      // Senza GitHub il task si fermerebbe subito: si spiega e si porta dove si sistema.
      return {
        id: "__quick_assign__",
        label: `Non si può assegnare: ${block.message}`,
        hint: block.section ? "apri ⚙" : "",
        icon: ClipboardList,
        keywords: "",
        run: () => {
          if (block.section) useStore.getState().setSettingsOpen(true, block.section);
          else useStore.getState().pushToast("WARN", block.message);
        },
      };
    }
    return {
      id: "__quick_assign__",
      label: `Assegna "${q}" → ${sel.name}`,
      hint: "task rapido",
      icon: ClipboardList,
      keywords: "",
      run: () => {
        assignRemote(sel.id, sel.name, q, undefined, sel.role, sel.instructions, metaRepo(sel)).catch((err: Error) =>
          useStore.getState().pushToast("ERROR", `Assegnazione a ${sel.name} non partita: ${err.message}`),
        );
      },
    };
  }, [query, agents, selectedAgentId, canEdit, block]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q
      ? commands.filter(
          (c) => `${c.label} ${c.hint ?? ""} ${c.keywords ?? ""}`.toLowerCase().includes(q),
        )
      : commands;
    if (quickAssign) return [quickAssign, ...base];
    return base;
  }, [commands, query, quickAssign]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      // focus after paint
      const t = setTimeout(() => inputRef.current?.focus(), 0);
      return () => clearTimeout(t);
    }
  }, [open]);

  useEffect(() => setActive(0), [query]);

  if (!open) return null;

  function runAt(i: number) {
    const cmd = filtered[i];
    if (!cmd) return;
    cmd.run();
    setOpen(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      {/* Collaudo 21/11, punto 6.9: anche la palette è una finestra per i lettori di schermo. */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Palette dei comandi"
        className="mt-[12vh] w-full max-w-xl animate-fade-in overflow-hidden rounded-xl border border-line bg-ink-850 shadow-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          aria-label="Cerca un comando"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, filtered.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runAt(active);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder="Digita un comando o cerca…"
          className="w-full border-b border-line bg-transparent px-4 py-3.5 text-sm text-slate-100 outline-hidden placeholder:text-mut"
        />
        <div className="max-h-[50vh] overflow-y-auto p-1.5">
          {filtered.length === 0 && (
            <div className="px-3 py-6 text-center text-[13px] text-mut">Nessun comando corrispondente</div>
          )}
          {filtered.map((c, i) => {
            const Icon = c.icon;
            return (
              <button
                key={c.id}
                onMouseEnter={() => setActive(i)}
                onClick={() => runAt(i)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13px] ${
                  i === active ? "bg-brand/20 text-white" : "text-slate-300"
                }`}
              >
                <Icon size={16} className="shrink-0 text-brand-soft" />
                <span className="flex-1">{c.label}</span>
                {c.hint && <span className="text-[11px] text-mut">{titleCase(c.hint)}</span>}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-[11px] text-mut">
          <span><kbd className="rounded-sm bg-ink-700 px-1">↑</kbd> <kbd className="rounded-sm bg-ink-700 px-1">↓</kbd> naviga</span>
          <span><kbd className="rounded-sm bg-ink-700 px-1">↵</kbd> esegui</span>
          <span><kbd className="rounded-sm bg-ink-700 px-1">esc</kbd> chiudi</span>
          <span className="ml-auto flex items-center gap-1"><Send size={11} /> {filtered.length} comandi</span>
        </div>
      </div>
    </div>
  );
}
