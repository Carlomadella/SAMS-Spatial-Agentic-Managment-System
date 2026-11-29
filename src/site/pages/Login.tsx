import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, MailCheck } from "lucide-react";
import { Container } from "../components/Container";
import { Logo } from "../components/Logo";
import { forgotPasswordRemote } from "../../lib/backend";
import { useAuth } from "../auth/AuthContext";
import { useNavigate } from "../router";
import { MIN_PASSWORD, PasswordHint } from "../components/PasswordHint";
import { ConsentNote } from "../components/ConsentNote";

/**
 * Pagina di accesso/registrazione — auth **reale** (Roadmap 4): account veri sul
 * runtime (email+password, hashing scrypt, sessione via bearer token). Su successo
 * reindirizza alla stanza. Il primo account registrato diventa owner.
 *
 * Ospita anche il "password dimenticata" (gestione password, 2026-07-15): la via di
 * rientro per chi è chiuso fuori, e l'avviso per chi deve ancora confermare l'indirizzo.
 */
export function Login() {
  const { user, loading, login, register } = useAuth();
  const navigate = useNavigate();
  // true dopo un accesso fatto da questo form: lì naviga già submit(), l'effetto sotto
  // non deve aggiungere una seconda voce alla cronologia.
  const signedInHere = useRef(false);

  // Chi ha già una sessione non deve rivedere il form: va dritto nella stanza.
  // replace, così "indietro" non riporta su /login.
  useEffect(() => {
    if (!loading && user && !signedInHere.current) navigate("/app", { replace: true });
  }, [loading, user, navigate]);
  const [mode, setMode] = useState<"login" | "signup" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isSignup = mode === "signup";
  const isForgot = mode === "forgot";

  function switchMode(next: "login" | "signup" | "forgot") {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError("Inserisci un'email valida.");
      return;
    }

    // "Password dimenticata": basta l'email, e la risposta è la stessa che l'account
    // esista o no — il server non rivela chi è registrato, e nemmeno questa schermata.
    if (isForgot) {
      setBusy(true);
      setError(null);
      const res = await forgotPasswordRemote(value);
      setBusy(false);
      if (res.ok) {
        setNotice(
          "Se esiste un account con questa email, riceverai un link per reimpostare la password. Controlla anche lo spam. Se non arriva niente, chiedi al proprietario del workspace un link di reset: può generarlo dal suo Profilo.",
        );
      } else {
        setError(res.error ?? "Richiesta non riuscita.");
      }
      return;
    }

    if (password.length < MIN_PASSWORD) {
      setError(`La password deve avere almeno ${MIN_PASSWORD} caratteri.`);
      return;
    }
    setBusy(true);
    setError(null);
    const res = isSignup ? await register(value, password, name.trim() || undefined) : await login(value, password);
    setBusy(false);

    // Registrazione riuscita ma senza sessione: l'indirizzo va confermato prima di entrare.
    if (res.ok && res.needsVerification) {
      setNotice("Ti abbiamo mandato un link per confermare il tuo indirizzo. Aprilo per attivare l'account.");
      return;
    }
    if (res.ok) {
      signedInHere.current = true;
      navigate("/app");
      return;
    }
    setError(res.error ?? "Operazione non riuscita.");
  }

  if (user && !signedInHere.current) return null;

  return (
    <Container className="flex min-h-[calc(100vh-4rem)] items-center justify-center py-16">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <Logo />
          <h1 className="mt-5 text-2xl font-semibold tracking-tight text-slate-50">
            {isForgot ? "Password dimenticata" : isSignup ? "Crea il tuo account" : "Bentornato"}
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {isForgot
              ? "Inserisci la tua email: ti mandiamo un link per reimpostarla."
              : isSignup
                ? "Registrati per entrare nella stanza."
                : "Accedi per entrare nella stanza."}
          </p>
        </div>

        <form onSubmit={submit} className="flex flex-col gap-3 rounded-2xl border border-line/70 bg-ink-900/40 p-6">
          {isSignup && (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-400">Nome</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ada Lovelace"
                className="rounded-lg border border-line bg-ink-950/60 px-3 py-2 text-sm text-slate-100 outline-hidden placeholder:text-slate-600 focus:border-brand/60"
              />
            </label>
          )}
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-slate-400">Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setError(null);
              }}
              placeholder="tu@esempio.com"
              className="rounded-lg border border-line bg-ink-950/60 px-3 py-2 text-sm text-slate-100 outline-hidden placeholder:text-slate-600 focus:border-brand/60"
            />
          </label>
          {/* In "password dimenticata" la password non c'entra: chiediamo solo l'email. */}
          {!isForgot && (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-400">Password</span>
              <input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                placeholder="••••••••"
                autoComplete={isSignup ? "new-password" : "current-password"}
                aria-describedby={isSignup ? "pw-hint" : undefined}
                className="rounded-lg border border-line bg-ink-950/60 px-3 py-2 text-sm text-slate-100 outline-hidden placeholder:text-slate-600 focus:border-brand/60"
              />
              {isSignup && <PasswordHint id="pw-hint" value={password} />}
            </label>
          )}

          {error && <p className="text-xs text-rose-400">{error}</p>}
          {notice && (
            <p className="flex items-start gap-1.5 text-xs text-emerald-400">
              <MailCheck size={14} className="mt-px shrink-0" />
              <span>{notice}</span>
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-1 inline-flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-[#fff] transition-all hover:bg-brand/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "Attendere…" : isForgot ? "Mandami il link" : isSignup ? "Registrati" : "Accedi"}
            <ArrowRight size={16} />
          </button>

          {isSignup && <ConsentNote />}

          {mode === "login" && (
            <button
              type="button"
              onClick={() => switchMode("forgot")}
              className="mt-1 self-center px-2 py-1.5 text-xs text-slate-500 transition-colors hover:text-slate-300"
            >
              Password dimenticata?
            </button>
          )}
        </form>

        <p className="mt-5 text-center text-sm text-slate-400">
          {isForgot ? (
            <>
              Te la sei ricordata?{" "}
              <button type="button" onClick={() => switchMode("login")} className="inline-block py-1 font-medium text-brand hover:underline">
                Torna all'accesso
              </button>
            </>
          ) : (
            <>
              {isSignup ? "Hai già un account?" : "Non hai un account?"}{" "}
              <button
                type="button"
                onClick={() => switchMode(isSignup ? "login" : "signup")}
                className="font-medium text-brand hover:underline"
              >
                {isSignup ? "Accedi" : "Registrati"}
              </button>
            </>
          )}
        </p>
      </div>
    </Container>
  );
}
