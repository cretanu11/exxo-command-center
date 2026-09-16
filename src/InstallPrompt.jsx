import React, { useEffect, useState } from "react";
import * as I from "lucide-react";

const DISMISS_KEY = "exxo-install-dismissed-until";
const SNOOZE_DAYS = 14;

function isStandalone() {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  );
}
function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}
function dismissedRecently() {
  const until = Number(localStorage.getItem(DISMISS_KEY) || 0);
  return Date.now() < until;
}

export default function InstallPrompt() {
  const [deferred, setDeferred] = useState(null);
  const [showIosHelp, setShowIosHelp] = useState(false);
  const [dismissed, setDismissed] = useState(dismissedRecently());
  useEffect(() => {
    if (isStandalone()) return;
    const onPrompt = (e) => {
      e.preventDefault();
      setDeferred(e);
    };
    addEventListener("beforeinstallprompt", onPrompt);
    if (isIos()) setShowIosHelp(true);
    return () => removeEventListener("beforeinstallprompt", onPrompt);
  }, []);
  function snooze() {
    localStorage.setItem(
      DISMISS_KEY,
      String(Date.now() + SNOOZE_DAYS * 24 * 60 * 60 * 1000),
    );
    setDismissed(true);
  }
  async function install() {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    setDeferred(null);
  }
  const mobile = window.matchMedia?.("(pointer: coarse)").matches;
  if (!mobile || dismissed || isStandalone() || (!deferred && !showIosHelp))
    return null;
  return (
    <div className="installBanner">
      <I.Smartphone />
      <div>
        <strong>Instalează EXXO pe telefon</strong>
        <small>
          {deferred
            ? "Merge ca o aplicație, fără bara browser-ului."
            : 'Deschide meniul "Distribuie" din Safari și alege "Adaugă pe ecranul principal".'}
        </small>
      </div>
      {deferred ? (
        <button className="primary" onClick={install}>
          Instalează
        </button>
      ) : null}
      <button className="hudClose installClose" onClick={snooze} aria-label="Închide">
        <I.X />
      </button>
    </div>
  );
}
