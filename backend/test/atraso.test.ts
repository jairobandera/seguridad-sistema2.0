import { describe, expect, it } from "vitest";
import { ControlAtraso, leerVisto, tipoPedazo } from "../src/modules/camaras/atraso";

/** Pedazo como los que manda go2rtc: pista 1 = imagen, 2 = sonido. */
function pedazo(pista: number, completa: boolean, largo = 1000): Buffer {
  const b = Buffer.alloc(largo);
  b.writeUInt32BE(100, 0);
  b.write("moof", 4, "latin1");
  b.write("tfhd", 32, "latin1");
  b.writeUInt32BE(0x020038, 36);
  b.writeUInt32BE(pista, 40);
  b.writeUInt32BE(completa ? 0x02000000 : 0x01010000, 52);
  return b;
}

describe("video atrasado", () => {
  it("reconoce los pedazos reales de go2rtc", () => {
    const real = (hex: string) => Buffer.concat([Buffer.from("00000064", "hex"), Buffer.from("moof"), Buffer.alloc(24), Buffer.from("tfhd"), Buffer.from(hex, "hex")]);
    expect(tipoPedazo(real("00020038000000010000005b00009ff702000000"))).toEqual({ imagen: true, completa: true });
    expect(tipoPedazo(real("0002003800000001000023280000250e01010000"))).toEqual({ imagen: true, completa: false });
    expect(tipoPedazo(real("0002003800000002000001400000028c02000000"))).toMatchObject({ imagen: false });
    expect(tipoPedazo(Buffer.from("cualquier otra cosa"))).toBeNull();
  });

  it("si el celular no da abasto saltea hasta la próxima imagen completa, sin cortar el sonido", () => {
    let t = 0;
    const c = new ControlAtraso(() => t);
    expect(c.pasa(pedazo(1, true))).toBe(true);
    c.visto(1000);
    expect(c.pasa(pedazo(1, false))).toBe(true); // queda sin confirmar
    t = 1900;
    expect(c.pasa(pedazo(1, false))).toBe(true);
    t = 2100;
    expect(c.pasa(pedazo(1, false))).toBe(false);
    expect(c.pasa(pedazo(1, true))).toBe(false); // todavía atrasado
    expect(c.pasa(pedazo(2, true))).toBe(true);
    c.visto(4000);
    expect(c.pasa(pedazo(1, false))).toBe(false); // al día, pero no se puede empezar por acá
    expect(c.pasa(pedazo(1, true))).toBe(true);
    expect(c.pasa(pedazo(1, false))).toBe(true);
    expect(c.saltos).toBe(1);
  });

  it("a una app vieja, que no confirma, le manda todo", () => {
    let t = 0;
    const c = new ControlAtraso(() => t);
    for (let i = 0; i < 500; i++) {
      t += 100;
      expect(c.pasa(pedazo(1, false))).toBe(true);
    }
  });

  it("solo toma como confirmación lo que es", () => {
    expect(leerVisto('{"type":"visto","value":1234}')).toBe(1234);
    for (const x of ['{"type":"mse","value":"avc1"}', '{"type":"visto","value":"x"}', '"visto"', "{visto"]) expect(leerVisto(x)).toBeNull();
  });
});
