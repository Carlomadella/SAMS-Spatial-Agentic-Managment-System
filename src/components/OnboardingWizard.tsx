import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Bot, Check, Compass, GitBranch, Sprout, X } from "lucide-react";
import { useStore } from "../store/useStore";
import { canAssign, canConfigure, type ViewerRole } from "../lib/roleUi";
import { useAssignBlock, type AssignBlock } from "../lib/assignGate";

const TOTAL = 2;

function dismiss() {
  try { localStorage.setItem("sams.welcomed", "1"); } catch { /* ignore */ }
}

export function OnboardingWizard() {
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const setTourOpen = useStore((s) => s.setTourOpen);
  const role = useStore((s) => s.viewerRole);
  const online = useStore((s) => s.backendOnline);
  const ready = useStore((s) => s.runtimeReady);
  // Solo l'owner può configurare il motore: per lui, se manca, l'ultimo bottone apre lì.
  const goToEngine = canConfigure(role) && online && !ready;
  // Motore a posto ma manca GitHub: l'ultimo bottone apre la sezione dove si collega.
  const block = useAssignBlock();
  const goToGithub = !goToEngine && canAssign(role) && block?.section ? block.section : null;
  const [open] = useState(() => {
    try { return !localStorage.getItem("sams.welcomed"); } catch { return false; }
  });
  const [step, setStep] = useState(0);
  const [closed, setClosed] = useState(false);
  const visible = open && !closed;

  // Esc chiude come "Salta" (in cattura e fermato: non deve deselezionare l'agente).
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      dismiss();
      setClosed(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [visible]);

  if (!visible) return null;

  function close() { dismiss(); setClosed(true); }
  // Un solo flusso (collaudo 21/11, 6.1 A): il tour parte solo se lo si chiede qui, o dal «?».
  function startTour() { close(); setTourOpen(true); }
  function next() {
    if (step < TOTAL - 1) { setStep(step + 1); }
    else {
      dismiss();
      setClosed(true);
      if (goToEngine) setSettingsOpen(true, "motore");
      else if (goToGithub) setSettingsOpen(true, goToGithub);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Benvenuto in SAMS"
        className="relative mx-4 w-full max-w-md animate-fade-in overflow-hidden rounded-2xl border border-line bg-ink-850 shadow-panel"
      >
        {/* close */}
        <button
          onClick={close}
          aria-label="Chiudi"
          className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-ink-700 hover:text-slate-200"
        >
          <X size={15} />
        </button>

        {/* step dots */}
        <div className="flex items-center justify-center gap-1.5 pt-5">
          {Array.from({ length: TOTAL }, (_, i) => (
            <span
              key={i}
              className={`h-1.5 rounded-full transition-all ${i === step ? "w-5 bg-brand" : "w-1.5 bg-ink-600"}`}
            />
          ))}
        </div>

        <div className="px-6 pb-6 pt-4">
          {step === 0 && (
            <>
              <h2 className="text-[22px] font-bold text-white">Benvenuto in SAMS</h2>
              <p className="mt-0.5 text-[12px] text-mut">Spatial Agentic Management System</p>
              <p className="mt-3 text-[13px] leading-relaxed text-slate-300">
                Una sala-ufficio 3D dove vivono i tuoi agenti AI. Ogni agente può leggere codice,
                scrivere file e aprire PR — tutto in autonomia, mentre lo guardi muoversi in scena.
              </p>
              <div className="mt-4 space-y-3">
                <FeatureRow icon={Bot} label="Agenti vivi" desc="Cliccali, assegna un task, guardali lavorare in tempo reale." />
                <FeatureRow icon={GitBranch} label="GitHub nativo" desc="Ogni agente opera sul tuo repo: legge, committa, apre PR." />
                <FeatureRow icon={Sprout} label="Commit Garden" desc="I tuoi push innaffiano una pianta 3D che cresce nel tempo." />
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <h2 className="text-[22px] font-bold text-white">Come iniziare</h2>
              <p className="mt-0.5 text-[12px] text-mut">Cosa ti serve per partire</p>
              <ol className="mt-4 space-y-4">
                {startSteps(role, online, ready, block).map((st, i) => (
                  <StepRow key={st.label} n={i + 1} label={st.label}>
                    {st.body}
                  </StepRow>
                ))}
              </ol>
              <div className="mt-5 flex items-center justify-between gap-3 rounded-lg border border-line bg-ink-800/60 px-3 py-2.5">
                <span className="text-[12px] leading-snug text-slate-300">Vuoi un giro dell&apos;interfaccia di 1 minuto?</span>
                <button onClick={startTour} className="btn h-7 shrink-0 border border-line text-[12px]">
                  <Compass size={13} /> Sì, fammi fare il giro
                </button>
              </div>
              <p className="mt-1.5 text-[11px] text-mut">Puoi rifarlo quando vuoi dal pulsante «?» in alto.</p>
            </>
          )}

          <div className="mt-6 flex items-center justify-between gap-3">
            <button onClick={close} className="text-[12px] text-mut transition-colors hover:text-slate-300">
              Salta
            </button>
            <button onClick={next} className="btn btn-primary gap-1.5">
              {step < TOTAL - 1 ? (
                <><ArrowRight size={14} /> Avanti</>
              ) : goToEngine || goToGithub ? (
                <><Check size={14} /> Apri impostazioni</>
              ) : (
                <><Check size={14} /> Inizia</>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * I passi del "Come iniziare", secondo chi entra e lo stato del runtime. Niente comandi
 * da terminale né provider consigliati: chi usa la versione ospitata non ha un terminale,
 * e un viewer non può aprire il Motore AI.
 */
function startSteps(role: ViewerRole, online: boolean, ready: boolean, block: AssignBlock | null): { label: string; body: ReactNode }[] {
  const steps: { label: string; body: ReactNode }[] = [];
  if (!online) {
    steps.push({
      label: "Aspetta il runtime",
      body: "Il server non risponde ancora. Se è appena partito o si sta risvegliando, ci vuole qualche secondo.",
    });
  } else if (!ready) {
    steps.push(
      canConfigure(role)
        ? { label: "Configura il motore", body: <>Apri ⚙ Impostazioni → <strong>Motore AI</strong>: scegli il fornitore del modello e incolla la sua chiave.</> }
        : { label: "Motore non ancora pronto", body: "Il motore AI lo configura il proprietario del workspace. Finché non lo fa, gli agenti non possono lavorare." },
    );
  }
  if (canAssign(role) && block) {
    steps.push(
      block.section === "github"
        ? { label: "Collega GitHub", body: <>Gli agenti lavorano sulle tue repo: apri ⚙ Impostazioni → <strong>Il tuo GitHub</strong>, collega l&apos;account e scegli la repo.</> }
        : block.section === "repository"
          ? { label: "Collega GitHub", body: <>Gli agenti non hanno ancora strumenti: apri ⚙ Impostazioni → <strong>GitHub del server</strong> e inserisci il token.</> }
          : { label: "Aspetta GitHub", body: block.message },
    );
  }
  steps.push(
    canAssign(role)
      ? { label: "Assegna il primo task", body: <>Clicca un agente in scena: si apre l&apos;<strong>Inspector</strong> (in basso a destra; su telefono il bottone «Inspector»). Scrivi il task in cima e premi <strong>Assegna</strong>.</> }
      : { label: "Guarda il lavoro", body: "Hai la sola lettura: segui gli agenti in scena, la chat e la cronologia dei task. Per assegnare lavoro chiedi al proprietario il ruolo editor." },
  );
  return steps;
}

function FeatureRow({ icon: Icon, label, desc }: { icon: typeof Bot; label: string; desc: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand/15">
        <Icon size={16} className="text-brand-soft" />
      </div>
      <div>
        <div className="text-[13px] font-semibold text-white">{label}</div>
        <div className="text-[12px] leading-snug text-mut">{desc}</div>
      </div>
    </div>
  );
}

function StepRow({ n, label, children }: { n: number; label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand/20 text-[11px] font-bold text-brand-soft">
        {n}
      </span>
      <div>
        <div className="text-[13px] font-semibold text-white">{label}</div>
        <div className="text-[12px] leading-snug text-mut">{children}</div>
      </div>
    </li>
  );
}
