export function speakRo(text) {
  if (!text || typeof window === "undefined" || !window.speechSynthesis)
    return;
  const say = () => {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ro-RO";
    u.rate = 1.02;
    u.pitch = 0.95;
    const voice = window.speechSynthesis
      .getVoices()
      .find((v) => /^ro/i.test(v.lang));
    if (voice) u.voice = voice;
    window.speechSynthesis.speak(u);
  };
  if (window.speechSynthesis.getVoices().length) say();
  else
    window.speechSynthesis.addEventListener("voiceschanged", say, {
      once: true,
    });
}
