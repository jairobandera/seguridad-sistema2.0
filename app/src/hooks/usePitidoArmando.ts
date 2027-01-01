import { useEffect } from "react";
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";

const pitido = require("../../assets/sounds/armando.wav");
/** Bajito a propósito: es para saber que se está armando, no para molestar. */
const VOLUMEN = 0.35;

/** Mientras `activo`, un pitido corto y suave cada 2 segundos. No suena con el celular en silencio ni corta la música. */
export function usePitidoArmando(activo: boolean) {
  useEffect(() => {
    if (!activo) return;
    setAudioModeAsync({ playsInSilentMode: false, interruptionMode: "mixWithOthers" }).catch(() => undefined);
    const p = createAudioPlayer(pitido);
    p.loop = true;
    p.volume = VOLUMEN;
    p.play();
    return () => {
      p.pause();
      p.remove();
    };
  }, [activo]);
}
