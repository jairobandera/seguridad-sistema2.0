import { api, apiConEstado } from "./cliente";
import type {
  AjustesCamara,
  SenalCamara,
  Barrio,
  CalidadCamara,
  Camara,
  CamaraAdmin,
  CamarasCasaAdmin,
  Casa,
  CasaAdmin,
  CasaGuardia,
  CasaGuardiaDetalle,
  CodigoMarca,
  Contacto,
  DispositivoAdmin,
  DispositivoCasa,
  EstadoCasa,
  EstadoDescarga,
  EstadoSistema,
  Evento,
  GrabacionesDia,
  LuzCamara,
  Miembro,
  OrigenGrabacion,
  Pagina,
  Paquete,
  ResultadoPruebaCamara,
  ResumenGuardia,
  Rol,
  RolCasa,
  Sesion,
  Sistemas,
  Usuario,
  UsuarioAdmin,
} from "./tipos";

const qs = (p: Record<string, string | number | undefined | null>) => {
  const s = Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
  return s ? `?${s}` : "";
};

// ---------------------------------------------------------------- Auth
export const auth = {
  login: (email: string, password: string) =>
    api<Sesion>("/auth/login", { metodo: "POST", cuerpo: { email, password }, sinAuth: true }),
  logout: (refreshToken: string | null, pushToken: string | null) =>
    api<void>("/auth/logout", { metodo: "POST", cuerpo: { refreshToken, pushToken }, sinAuth: true }),
  /** Crear cuenta desde la app (con código de barrio "B-…", de familia "F-…" o sin código) */
  registro: (d: {
    nombre: string;
    apellido: string;
    email: string;
    password: string;
    telefono: string | null;
    codigo: string | null;
    direccion: { calle: string; numero: string; manzana: string | null } | null;
  }) => api<Sesion>("/auth/registro", { metodo: "POST", cuerpo: d, sinAuth: true }),
  /** "Olvidé mi contraseña": manda un código de 6 números al email (responde igual si no existe) */
  olvidePassword: (email: string) => api<void>("/auth/olvide-password", { metodo: "POST", cuerpo: { email }, sinAuth: true }),
  restablecerPassword: (email: string, codigo: string, nueva: string) =>
    api<Sesion>("/auth/restablecer-password", { metodo: "POST", cuerpo: { email, codigo, nueva }, sinAuth: true }),
  cambiarPassword: (actual: string, nueva: string) =>
    api<Sesion>("/auth/cambiar-password", { metodo: "POST", cuerpo: { actual, nueva } }),
};

// ---------------------------------------------------------------- Yo
export const yo = {
  obtener: () => api<Usuario>("/api/me"),
  actualizar: (d: { nombre?: string; apellido?: string; telefono?: string | null }) =>
    api<Usuario>("/api/me", { metodo: "PUT", cuerpo: d }),
  registrarPush: (token: string, plataforma: string) =>
    api<void>("/api/push-tokens", { metodo: "POST", cuerpo: { token, plataforma } }),
  pruebaPush: () => api<{ enviados: number }>("/api/me/notificacion-prueba", { metodo: "POST" }),
};

// ---------------------------------------------------------------- Cliente
export const casas = {
  mias: () => api<Casa[]>("/api/casas/mias"),
  obtener: (id: number) => api<Casa>(`/api/casas/${id}`),
  /** `excluir`: dispositivos que quedan afuera de este armado (armado parcial). `camaras`: las que vigilan */
  alarma: (id: number, armada: boolean, excluir: number[] = [], camaras?: number[]) =>
    api<{ estado: EstadoCasa; advertencia: string | null }>(`/api/casas/${id}/alarma`, { metodo: "PUT", cuerpo: { armada, excluir, camaras } }),
  /** Vuelve a intentar armar solo los dispositivos que no respondieron */
  reintentarAlarma: (id: number) =>
    api<{ estado: EstadoCasa; advertencia: string | null }>(`/api/casas/${id}/alarma/reintentar`, { metodo: "POST" }),
  eventos: (id: number, cursor?: number, limit = 25) => api<Pagina<Evento>>(`/api/casas/${id}/eventos${qs({ cursor, limit })}`),
  miembros: (id: number) => api<Miembro[]>(`/api/casas/${id}/miembros`),
  agregarMiembro: (id: number, email: string) => api<Miembro>(`/api/casas/${id}/miembros`, { metodo: "POST", cuerpo: { email } }),
  codigoFamilia: (id: number) => api<{ codigoFamilia: string }>(`/api/casas/${id}/codigo-familia`, { metodo: "POST" }),
  quitarMiembro: (id: number, usuarioId: number) => api<void>(`/api/casas/${id}/miembros/${usuarioId}`, { metodo: "DELETE" }),
  /** `nombre`: el que eligió el dueño para el dispositivo nuevo ("Puerta trasera"). */
  codigoVinculacion: (id: number, nombre?: string) =>
    api<{ codigo: string; expiraEn: string }>(`/api/casas/${id}/codigo-vinculacion`, { metodo: "POST", cuerpo: { nombre } }),
};

export const contactos = {
  listar: () => api<Contacto[]>("/api/contactos"),
  crear: (c: Omit<Contacto, "id">) => api<Contacto>("/api/contactos", { metodo: "POST", cuerpo: c }),
  editar: (id: number, c: Omit<Contacto, "id">) => api<Contacto>(`/api/contactos/${id}`, { metodo: "PUT", cuerpo: c }),
  borrar: (id: number) => api<void>(`/api/contactos/${id}`, { metodo: "DELETE" }),
};

export const placas = {
  renombrar: (id: number, nombre: string) => api<DispositivoCasa>(`/api/dispositivos/${id}`, { metodo: "PUT", cuerpo: { nombre } }),
  tokenConfig: (id: number) => api<{ token: string; expiraEn: string }>(`/api/dispositivos/${id}/token-config`, { metodo: "POST" }),
  modoConfig: (id: number) =>
    apiConEstado<{ ok: boolean; mensaje?: string }>(`/api/dispositivos/${id}/modo-config`, { metodo: "POST" }),
  reiniciar: (id: number) =>
    apiConEstado<{ ok: boolean; mensaje?: string }>(`/api/dispositivos/${id}/reiniciar`, { metodo: "POST" }),
  reset: (id: number) => apiConEstado<{ ok: boolean; mensaje?: string }>(`/api/dispositivos/${id}/reset`, { metodo: "POST" }),
  desvincular: (id: number) => api<void>(`/api/dispositivos/${id}/vinculo`, { metodo: "DELETE" }),
};

// ---------------------------------------------------------------- Cámaras
export type AccionPtz =
  | { accion: "mover"; x?: number; y?: number; zoom?: number }
  | { accion: "detener" }
  | { accion: "ir"; posicion: number }
  | { accion: "guardar"; posicion: number };

export const camaras = {
  deCasa: (casaId: number) => api<Camara[]>(`/api/camaras/casa/${casaId}`),
  /** Pase de un solo uso (60 s) para abrir el video en vivo por WebSocket */
  sesion: (id: number) => api<{ url: string; venceEn: string }>(`/api/camaras/${id}/sesion`, { metodo: "POST" }),
  ptz: (id: number, a: AccionPtz) => api<void>(`/api/camaras/${id}/ptz`, { metodo: "POST", cuerpo: a }),
  posiciones: (id: number) => api<{ posiciones: number[] | null }>(`/api/camaras/${id}/posiciones`),
  /** Señal WiFi que mide la cámara */
  senal: (id: number) => api<SenalCamara>(`/api/camaras/${id}/senal`),
  ajustes: (id: number) => api<AjustesCamara>(`/api/camaras/${id}/ajustes`),
  cambiarAjustes: (id: number, a: { movimiento?: boolean; luz?: LuzCamara }) =>
    api<AjustesCamara>(`/api/camaras/${id}/ajustes`, { metodo: "PUT", cuerpo: a }),
  /** Ruta de la foto actual (se pide con el token en la cabecera) */
  rutaFoto: (id: number) => `/api/camaras/${id}/foto`,
  /** Foto de la persona que disparó la alarma */
  rutaFotoDeteccion: (eventoId: number) => `/api/camaras/detecciones/${eventoId}`,
  grabaciones: (id: number, fecha: string, origen: OrigenGrabacion) =>
    api<GrabacionesDia>(`/api/camaras/${id}/grabaciones?fecha=${fecha}&origen=${origen}`),
  /** Días del mes ("AAAA-MM") con algo grabado */
  diasConGrabaciones: (id: number, mes: string, origen: OrigenGrabacion) =>
    api<{ mes: string; dias: string[] }>(`/api/camaras/${id}/grabaciones/dias?mes=${mes}&origen=${origen}`),
  /** Pide armar un pedazo de video (hasta 10 min). Se sigue con estadoDescarga */
  pedirDescarga: (id: number, d: { desde: string; hasta: string; origen: OrigenGrabacion }) =>
    api<{ id: string }>(`/api/camaras/${id}/grabaciones/descarga`, { metodo: "POST", cuerpo: d }),
  estadoDescarga: (descargaId: string) => api<EstadoDescarga>(`/api/camaras/descargas/${descargaId}`),
  cancelarDescarga: (descargaId: string) => api<void>(`/api/camaras/descargas/${descargaId}`, { metodo: "DELETE" }),
  /** Pase de un solo uso (60 s) para ver una grabación por WebSocket */
  sesionGrabacion: (id: number, d: { desde: string; hasta: string; origen: OrigenGrabacion }) =>
    api<{ url: string; venceEn: string }>(`/api/camaras/${id}/grabaciones/sesion`, { metodo: "POST", cuerpo: d }),
};

// ---------------------------------------------------------------- Guardia
export const guardia = {
  resumen: () => api<ResumenGuardia>("/api/guardia/resumen"),
  casas: () => api<CasaGuardia[]>("/api/guardia/casas"),
  casa: (id: number) => api<CasaGuardiaDetalle>(`/api/guardia/casas/${id}`),
  eventos: (p: { estado?: string; casaId?: number; cursor?: number } = {}) =>
    api<Pagina<Evento>>(`/api/guardia/eventos${qs({ ...p, limit: 30 })}`),
  tomar: (id: number) => api<Evento>(`/api/guardia/eventos/${id}/tomar`, { metodo: "POST" }),
  resolver: (id: number, resultado: "RESUELTO" | "FALSA_ALARMA", nota?: string) =>
    api<Evento>(`/api/guardia/eventos/${id}/resolver`, { metodo: "POST", cuerpo: { resultado, nota } }),
  resolverTodo: (casaId: number) => api<{ resueltos: number }>(`/api/guardia/casas/${casaId}/resolver-todo`, { metodo: "POST", cuerpo: {} }),
};

// ---------------------------------------------------------------- Admin
export interface DatosUsuario {
  nombre: string;
  apellido: string;
  email: string;
  telefono?: string | null;
  rol: Rol;
  activo?: boolean;
  /** Barrios que cubre (solo guardias) */
  barrioIds?: number[];
}

export interface DatosCasa {
  nombre?: string | null;
  calle?: string | null;
  numero?: string | null;
  manzana?: string | null;
  paquete?: Paquete;
  barrioId?: number | null;
  retardoEntradaSeg?: number;
  activa?: boolean;
}

export interface DatosCamara {
  nombre: string;
  marca: CodigoMarca;
  ipLocal: string;
  puertoRtsp?: number;
  puertoOnvif?: number | null;
  puertoRtspExterno?: number | null;
  puertoOnvifExterno?: number | null;
  usuario?: string;
  /** undefined = no cambia; "" = sin contraseña */
  password?: string;
  rutaRtsp?: string | null;
  calidad?: CalidadCamara;
  tienePtz?: boolean;
  activa?: boolean;
}

export const adminCamaras = {
  deCasa: (casaId: number) => api<CamarasCasaAdmin>(`/api/camaras/admin/casa/${casaId}`),
  ajustes: (casaId: number, d: { direccionPublica?: string | null; guardiaVeCamaras?: boolean; memoriaExterna?: boolean; memoriaExternaSiempre?: boolean }) =>
    api<CamarasCasaAdmin["ajustes"]>(`/api/camaras/admin/casa/${casaId}/ajustes`, { metodo: "PUT", cuerpo: d }),
  crear: (casaId: number, d: DatosCamara) => api<CamaraAdmin>(`/api/camaras/admin/casa/${casaId}`, { metodo: "POST", cuerpo: d }),
  editar: (id: number, d: Partial<DatosCamara>) => api<CamaraAdmin>(`/api/camaras/admin/${id}`, { metodo: "PUT", cuerpo: d }),
  borrar: (id: number) => api<void>(`/api/camaras/admin/${id}`, { metodo: "DELETE" }),
  /** Borra todas las grabaciones de la tarjeta (INTERNA) o de la nube (EXTERNA) */
  vaciar: (id: number, origen: OrigenGrabacion) => api<void>(`/api/camaras/admin/${id}/vaciar`, { metodo: "POST", cuerpo: { origen } }),
  /** Guarda, lee y borra un archivo chico en Backblaze */
  probarNube: () => api<{ ok: boolean; mensaje: string }>("/api/camaras/admin/nube/probar", { metodo: "POST" }),
  probar: (d: DatosCamara & { casaId: number; camaraId?: number }) =>
    api<ResultadoPruebaCamara>("/api/camaras/admin/probar", { metodo: "POST", cuerpo: d }),
};

export const admin = {
  usuarios: (p: { q?: string; rol?: Rol } = {}) => api<UsuarioAdmin[]>(`/api/admin/usuarios${qs(p)}`),
  crearUsuario: (d: DatosUsuario) =>
    api<{ usuario: UsuarioAdmin; passwordTemporal: string | null }>("/api/admin/usuarios", { metodo: "POST", cuerpo: d }),
  editarUsuario: (id: number, d: Partial<DatosUsuario>) => api<UsuarioAdmin>(`/api/admin/usuarios/${id}`, { metodo: "PUT", cuerpo: d }),
  resetPassword: (id: number) => api<{ passwordTemporal: string }>(`/api/admin/usuarios/${id}/reset-password`, { metodo: "POST" }),
  casas: (p: { q?: string; paquete?: Paquete; barrioId?: number } = {}) => api<CasaAdmin[]>(`/api/admin/casas${qs(p)}`),
  casa: (id: number) => api<CasaAdmin>(`/api/admin/casas/${id}`),
  crearCasa: (d: DatosCasa & { miembros?: { usuarioId: number; rol: RolCasa }[] }) =>
    api<CasaAdmin>("/api/admin/casas", { metodo: "POST", cuerpo: d }),
  editarCasa: (id: number, d: DatosCasa) => api<CasaAdmin>(`/api/admin/casas/${id}`, { metodo: "PUT", cuerpo: d }),
  miembros: (id: number, miembros: { usuarioId: number; rol: RolCasa }[]) =>
    api<CasaAdmin>(`/api/admin/casas/${id}/miembros`, { metodo: "PUT", cuerpo: { miembros } }),
  dispositivos: (estado?: string) => api<DispositivoAdmin[]>(`/api/admin/dispositivos${qs({ estado })}`),
  sistema: () => api<EstadoSistema>("/api/admin/sistema"),
  sistemas: () => api<Sistemas>("/api/admin/sistemas"),
  barrios: () => api<Barrio[]>("/api/admin/barrios"),
  crearBarrio: (d: { nombre: string; tieneGuardia: boolean }) => api<Barrio>("/api/admin/barrios", { metodo: "POST", cuerpo: d }),
  codigoBarrio: (id: number) => api<Barrio>(`/api/admin/barrios/${id}/codigo`, { metodo: "POST" }),
  editarBarrio: (id: number, d: Partial<Omit<Barrio, "id">>) => api<Barrio>(`/api/admin/barrios/${id}`, { metodo: "PUT", cuerpo: d }),
};
