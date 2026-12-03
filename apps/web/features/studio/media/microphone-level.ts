// Observe the existing call stream locally. The graph has no playback destination.
export function observeMicrophoneLevel(stream: MediaStream, ring: HTMLElement) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let context: AudioContext | undefined;
  let frame = 0;

  function stop() {
    cancelAnimationFrame(frame);
    ring.style.removeProperty("--mic-level");
    if (context && context.state !== "closed") void context.close().catch(() => {});
    context = undefined;
  }

  function sync() {
    stop();
    if (document.hidden || motion.matches || typeof AudioContext === "undefined") return;
    try {
      const audio = new AudioContext();
      context = audio;
      const analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let level = 0;
      let lastSampleAt = -Infinity;
      let lastPainted: string | undefined;
      function sample(now: number) {
        if (context !== audio || document.hidden || motion.matches) return;
        frame = requestAnimationFrame(sample);
        const elapsed = now - lastSampleAt;
        if (elapsed < 1000 / 30) return;
        lastSampleAt = now;
        try {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += sample * sample;
          const rms = Math.sqrt(sum / samples.length);
          const next = Math.min(1, Math.max(0, (rms - 0.004) * 12));
          level = Math.max(next, level * Math.exp(-elapsed / 110));
          const painted = level.toFixed(2);
          if (lastPainted !== painted) {
            ring.style.setProperty("--mic-level", painted);
            lastPainted = painted;
          }
        } catch {
          stop();
        }
      }
      void audio.resume().then(() => sample(performance.now()), () => { if (context === audio) stop(); });
    } catch {
      stop();
    }
  }

  sync();
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", sync);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    motion.removeEventListener("change", sync);
    stop();
  };
}
