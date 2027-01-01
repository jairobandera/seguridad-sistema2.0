// Tipos de la API (ver docs/protocolo.md)

export type Rol = "ADMIN" | "GUARDIA" | "CLIENTE";
export type RolCasa = "DUENO" | "FAMILIAR";
export type Severidad = "INFO" | "ALERTA" | "CRITICA";
export type EstadoAtencion = "PENDIENTE" | "EN_CURSO" | "RESUELTO" | "FALSA_ALARMA";
/** BARRIO: casa dentro de un barrio (con o sin guardia). INDIVIDUAL: casa suelta, sin guardia. */
export type Paquete = "BARRIO" | "INDIVIDUAL";

export interface CasaResumen {
  id: number;
  nombre: string | null;
  calle: string | null;
  numero: string | null;
  paquete: Paquete;
  barrio: string | null;
  rolCasa: RolCasa;
}

export interface Usuario {
  id: number;
  nombre: string;
  apellido: string;
  email: string;
  telefono: string | null;
  rol: Rol;
  activo: boolean;
  debeCambiarPassword: boolean;
  casas: CasaResumen[];
}

export interface Sesion {
  accessToken: string;
  refreshToken: string;
  usuario: Usuario;
}

/** Un dispositivo de la casa ("Puerta principal", "Ventana cocina"...) con su estado en vivo. */
export interface DispositivoCasa {
  id: number;
  deviceId: string;
  nombre: string | null;
  online: boolean;
  puertaAbierta: boolean | null;
  rssi: number | null;
  ssid: string | null;
  /** % de la batería (null si no tiene batería conectada) */
  bateria: number | null;
  /** El cargador de la pila está enchufado (el % sube de a poco) */
  cargando?: boolean;
  /** Armado parcial: quedó afuera de la alarma (no la dispara) */
  excluido: boolean;
  /** Armado de este dispositivo: se espera que conteste, ya está armado o no respondió. null = desarmado */
  armado?: "PENDIENTE" | "LISTO" | "FALLO" | null;
  /** Duerme para ahorrar batería (con la alarma desarmada). Se despierta con la puerta y solo cada minuto */
  durmiendo?: boolean;
  firmwareVersion: string | null;
  ultimaConexion: string | null;
}

export interface EstadoCasa {
  casaId: number;
  alarmaArmada: boolean;
  /** Se está armando: se espera que contesten los dispositivos (si todavía no está armada, nada suena) */
  armando?: boolean;
  /** Alguno abierto */
  puertaAbierta: boolean;
  /** Todos conectados */
  online: boolean;
  dispositivosOffline: number;
  /** Armada dejando algún dispositivo afuera */
  armadoParcial: boolean;
  tieneGuardia: boolean;
  dispositivos: DispositivoCasa[];
  /** Cámaras que pueden vigilar (buscar personas) con la alarma armada */
  camaras?: CamaraVigia[];
  /** Desde cuándo pueden avisar: antes es tiempo para salir de la casa */
  camarasDesde?: string | null;
}

/** Una cámara dentro del armado. */
export interface CamaraVigia {
  id: number;
  nombre: string;
  /** Elegida para vigilar en este armado */
  vigila: boolean;
  /** Se espera su imagen, ya vigila, no respondió al armar o se cortó mientras vigilaba */
  estado: "PENDIENTE" | "LISTO" | "FALLO" | "CAIDA" | null;
}

export interface Casa {
  id: number;
  codigo: string;
  nombre: string | null;
  calle: string | null;
  numero: string | null;
  manzana: string | null;
  paquete: Paquete;
  barrio: string | null;
  alarmaArmada: boolean;
  retardoEntradaSeg: number;
  rolCasa: RolCasa | null;
  estado: EstadoCasa | null;
  /** Código para que se registren familiares (solo lo recibe el dueño) */
  codigoFamilia: string | null;
}

export interface Evento {
  id: number;
  tipo: string;
  severidad: Severidad;
  fechaHora: string;
  alarmaArmada: boolean;
  /** Dato extra del evento (ej. % de batería en BATERIA_BAJA) */
  valor: string | null;
  casa: { id: number; nombre: string | null; calle: string | null; numero: string | null; manzana: string | null; barrio: string | null } | null;
  dispositivo: { deviceId: string; nombre: string | null } | null;
  /** La cámara que vio a una persona (PERSONA_DETECTADA) */
  camara?: { id: number; nombre: string } | null;
  tieneFoto?: boolean;
  usuario: { id: number; nombre: string } | null;
  estado: {
    estado: EstadoAtencion;
    guardia: { id: number; nombre: string } | null;
    nota: string | null;
    tomadoEn: string | null;
    resueltoEn: string | null;
  } | null;
}

export interface Pagina<T> {
  items: T[];
  siguiente: number | null;
}

export interface Contacto {
  id: number;
  nombre: string;
  telefono: string;
  relacion: string | null;
}

export interface Miembro {
  usuarioId: number;
  rol: RolCasa;
  nombre: string;
  apellido: string;
  email: string;
  telefono: string | null;
}

// Guardia
export interface ResumenGuardia {
  pendientes: number;
  enCurso: number;
  casasArmadas: number;
  casasActivas: number;
  dispositivosOffline: number;
  puertasAbiertas: number;
}

export interface CasaGuardia {
  id: number;
  codigo: string;
  nombre: string | null;
  calle: string | null;
  numero: string | null;
  manzana: string | null;
  barrio: string | null;
  alarmaArmada: boolean;
  dueno: { nombre: string; telefono: string | null } | null;
  cantidadDispositivos: number;
  dispositivosOffline: number;
  puertaAbierta: boolean;
  alertasAbiertas: number;
}

export interface CasaGuardiaDetalle {
  id: number;
  codigo: string;
  nombre: string | null;
  calle: string | null;
  numero: string | null;
  manzana: string | null;
  barrio: string | null;
  estado: EstadoCasa | null;
  miembros: { usuarioId: number; rol: RolCasa; nombre: string; telefono: string | null }[];
  contactos: { nombre: string; telefono: string; relacion: string | null }[];
  eventos: Evento[];
}

// Admin
export interface UsuarioAdmin {
  id: number;
  nombre: string;
  apellido: string;
  email: string;
  telefono: string | null;
  rol: Rol;
  activo: boolean;
  debeCambiarPassword: boolean;
  membresias?: { rol: RolCasa; casaId: number }[];
  /** Barrios que cubre (solo guardias) */
  barrioIds?: number[];
}

export interface Barrio {
  id: number;
  nombre: string;
  tieneGuardia: boolean;
  activo: boolean;
  /** Código que se les da a los vecinos para registrarse en el barrio */
  codigoRegistro: string | null;
}

export interface ResumenCasas {
  casas: number;
  casasArmadas: number;
  dispositivos: number;
  dispositivosOffline: number;
}

/** Todos los sistemas que se brindan: barrios e individuales. */
export interface Sistemas {
  barrios: (Barrio & ResumenCasas & { guardias: { id: number; nombre: string }[] })[];
  individuales: ResumenCasas;
}

export interface DispositivoAdmin {
  id: number;
  deviceId: string;
  nombre: string | null;
  casaId: number | null;
  online: boolean;
  puertaAbierta: boolean | null;
  wifiSsid: string | null;
  wifiRssi: number | null;
  bateria: number | null;
  cargando?: boolean;
  firmwareVersion: string | null;
  ultimaConexion: string | null;
  vinculadoEn: string | null;
  casa?: { id: number; nombre: string | null; calle: string | null; numero: string | null; barrio: string | null } | null;
}

export interface CasaAdmin {
  id: number;
  codigo: string;
  nombre: string | null;
  calle: string | null;
  numero: string | null;
  manzana: string | null;
  paquete: Paquete;
  barrioId: number | null;
  barrio: string | null;
  tieneGuardia: boolean;
  alarmaArmada: boolean;
  retardoEntradaSeg: number;
  activa: boolean;
  miembros: (Miembro & { id: number })[];
  dispositivos: DispositivoAdmin[];
}

export interface EstadoSistema {
  db: boolean;
  mqtt: { activo: boolean; clientes: number };
  sms: boolean;
  conteos: { usuarios: number; casas: number; individuales: number; barrios: number; placas: number; placasOnline: number; pushTokens: number };
  version: string;
  uptimeSeg: number;
}

// Cámaras IP
export type CodigoMarca = "ICSEE_DVRIP" | "ICSEE" | "HIKVISION" | "DAHUA" | "TAPO" | "ONVIF" | "RTSP";
export type CalidadCamara = "ALTA" | "BAJA";

/** Lo que ve el cliente (sin datos de conexión). */
export interface Camara {
  id: number;
  casaId: number;
  nombre: string;
  marca: CodigoMarca;
  tienePtz: boolean;
  orden: number;
  activa: boolean;
  /** La casa tiene la memoria externa (nube). Solo viene en la lista de la casa */
  memoriaExterna?: boolean;
}

export type LuzCamara = "APAGADA" | "AUTOMATICA" | "PRENDIDA";

/** Ajustes de la cámara que se manejan desde el visor. null = esa cámara no lo permite. */
export interface AjustesCamara {
  movimiento: boolean | null;
  /** AUTOMATICA = se prende de noche si detecta a alguien. OTRO = un modo elegido en ICSee */
  luz: LuzCamara | "OTRO" | null;
}

/** Señal WiFi que mide la propia cámara. */
export interface SenalCamara {
  /** null = la cámara no lo informa (otra marca) */
  conexion: "WIFI" | "CABLE" | "SIN_CONEXION" | null;
  /** 1 a 100. Solo con WIFI */
  senal: number | null;
}

/** Dónde están las grabaciones: INTERNA = tarjeta SD de la cámara; EXTERNA = nube (extra del plan). */
export type OrigenGrabacion = "INTERNA" | "EXTERNA";

/** Lo grabado un día. Las horas son las de la cámara ("AAAA-MM-DD HH:MM:SS"). */
export interface GrabacionesDia {
  origen: OrigenGrabacion;
  fecha: string;
  /** Solo INTERNA. null = la cámara no tiene tarjeta */
  memoria: { totalMb: number; libreMb: number; desde: string | null } | null;
  /** Solo EXTERNA: desde cuándo hay, hasta qué hora se copió y cuántos días se guardan */
  nube?: { desde: string | null; copiadoHasta: string | null; dias: number; soloConAlarma?: boolean };
  tramos: { desde: string; hasta: string }[];
}

/** Cómo va un video que se está preparando para descargar. */
export interface EstadoDescarga {
  estado: "preparando" | "listo" | "error";
  /** 0 a 1 */
  avance: number;
  mensaje: string | null;
  bytes: number;
  /** Ruta para bajarlo con el navegador (no pide sesión y vence a la media hora) */
  url: string | null;
}

/** Panel admin: todo menos la contraseña. */
export interface CamaraAdmin extends Camara {
  ipLocal: string;
  puertoRtsp: number;
  puertoOnvif: number | null;
  puertoRtspExterno: number | null;
  puertoOnvifExterno: number | null;
  usuario: string;
  tienePassword: boolean;
  rutaRtsp: string | null;
  calidad: CalidadCamara;
  /** Copia a la memoria externa */
  nube?: { bytes: number; copiaHasta: string | null; copiaEn: string | null; copiaError: string | null; vaciando?: boolean };
}

export interface CamarasCasaAdmin {
  ajustes: { id: number; direccionPublica: string | null; guardiaVeCamaras: boolean; memoriaExterna?: boolean; memoriaExternaSiempre?: boolean; ipPublicaPlaca: string | null };
  /** Backblaze configurado en el servidor */
  nubeDisponible?: boolean;
  /** go2rtc configurado en el servidor (sin eso no hay video, el giro igual anda) */
  videoDisponible: boolean;
  camaras: CamaraAdmin[];
}

export interface ResultadoPruebaCamara {
  destino: { host: string; puertoRtsp: number; puertoOnvif: number | null; origen: "manual" | "placa" | "local" };
  video: { ok: boolean; mensaje: string };
  imagen: { ok: boolean; mensaje: string } | null;
  control: { ok: boolean; mensaje: string; fabricante?: string | null; modelo?: string | null; ptz?: boolean } | null;
}
