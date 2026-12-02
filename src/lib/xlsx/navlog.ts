import type { Leg, WaypointMeta } from "@/lib/vfr/nav";

type ZipEntry = {
  name: string;
  data: Uint8Array;
};

export type NavlogType = "VFR" | "CPL";

type NavlogExportInput = {
  navlogType?: NavlogType;
  waypoints: WaypointMeta[];
  legs: Leg[];
  totalDistance: number;
  totalTime: number;
  totalFuel: number;
  fuelUnit: "L" | "USG";
  fuelUnitLabel: string;
  windDirection?: number;
  windSpeed?: number;
  alternateFuel?: number;
  msaByLeg?: Array<number | null>;
};

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const L_TO_US_GAL = 0.2641720524;
const FIXED_FUEL_USG = {
  reserve: 6,
  extra: 4,
  taxi: 1,
};
export const NAVLOG_WAYPOINT_LIMIT = 19;
export const NAVLOG_LEG_LIMIT = 18;
const encoder = new TextEncoder();

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function toArrayBuffer(data: Uint8Array) {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

function writeUint16(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}

function writeUint32(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function writeBytes(out: number[], data: Uint8Array) {
  for (const byte of data) out.push(byte);
}

function writeZip(entries: ZipEntry[]) {
  const out: number[] = [];
  const central: number[] = [];
  const metadata = entries.map((entry) => ({
    ...entry,
    nameBytes: encoder.encode(entry.name),
    crc: crc32(entry.data),
    offset: 0,
  }));

  for (const entry of metadata) {
    entry.offset = out.length;
    writeUint32(out, 0x04034b50);
    writeUint16(out, 20);
    writeUint16(out, 0);
    writeUint16(out, 0);
    writeUint16(out, 0);
    writeUint16(out, 0);
    writeUint32(out, entry.crc);
    writeUint32(out, entry.data.length);
    writeUint32(out, entry.data.length);
    writeUint16(out, entry.nameBytes.length);
    writeUint16(out, 0);
    writeBytes(out, entry.nameBytes);
    writeBytes(out, entry.data);
  }

  const centralOffset = out.length;
  for (const entry of metadata) {
    writeUint32(central, 0x02014b50);
    writeUint16(central, 20);
    writeUint16(central, 20);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint32(central, entry.crc);
    writeUint32(central, entry.data.length);
    writeUint32(central, entry.data.length);
    writeUint16(central, entry.nameBytes.length);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint32(central, 0);
    writeUint32(central, entry.offset);
    writeBytes(central, entry.nameBytes);
  }
  writeBytes(out, new Uint8Array(central));

  writeUint32(out, 0x06054b50);
  writeUint16(out, 0);
  writeUint16(out, 0);
  writeUint16(out, entries.length);
  writeUint16(out, entries.length);
  writeUint32(out, central.length);
  writeUint32(out, centralOffset);
  writeUint16(out, 0);

  return new Uint8Array(out);
}

export function navlogMinutesText(hours: number | null) {
  if (hours === null || !Number.isFinite(hours)) return "";
  return `${Math.round(hours * 60)} min`;
}

function usGallonsToExportUnit(value: number, fuelUnit: NavlogExportInput["fuelUnit"]) {
  return fuelUnit === "USG" ? value : value / L_TO_US_GAL;
}

function fuelText(value: number, unitLabel: string) {
  return `${value.toFixed(1)} ${unitLabel}`;
}

export function navlogFuelSummary(input: Pick<NavlogExportInput, "totalFuel" | "fuelUnit" | "fuelUnitLabel" | "alternateFuel">) {
  const contingency = input.totalFuel * 0.05;
  const alternate = Math.max(0, input.alternateFuel ?? 0);
  const reserve = usGallonsToExportUnit(FIXED_FUEL_USG.reserve, input.fuelUnit);
  const extra = usGallonsToExportUnit(FIXED_FUEL_USG.extra, input.fuelUnit);
  const taxi = usGallonsToExportUnit(FIXED_FUEL_USG.taxi, input.fuelUnit);
  const block = input.totalFuel + contingency + alternate + reserve + extra + taxi;

  return [
    { label: "trip", value: input.totalFuel, text: fuelText(input.totalFuel, input.fuelUnitLabel) },
    { label: "cont. 5%", value: contingency, text: fuelText(contingency, input.fuelUnitLabel) },
    { label: "alternate", value: alternate, text: fuelText(alternate, input.fuelUnitLabel) },
    { label: "reserve", value: reserve, text: fuelText(reserve, input.fuelUnitLabel) },
    { label: "extra", value: extra, text: fuelText(extra, input.fuelUnitLabel) },
    { label: "taxi", value: taxi, text: fuelText(taxi, input.fuelUnitLabel) },
    { label: "Block", value: block, text: fuelText(block, input.fuelUnitLabel) },
  ];
}

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function threeDigits(value: number) {
  return String(((Math.round(value) % 360) + 360) % 360).padStart(3, "0");
}

function windVector(input: NavlogExportInput, leg?: Leg) {
  const direction = Number.isFinite(leg?.windDirection)
    ? Math.round(leg?.windDirection ?? 0)
    : Number.isFinite(input.windDirection)
      ? Math.round(input.windDirection ?? 0)
      : 0;
  const speed = Number.isFinite(leg?.windSpeed)
    ? Math.round(leg?.windSpeed ?? 0)
    : Number.isFinite(input.windSpeed)
      ? Math.round(input.windSpeed ?? 0)
      : 0;
  return threeDigits(direction) + `/${speed}`;
}

function validateCapacity(input: NavlogExportInput) {
  if (input.waypoints.length > NAVLOG_WAYPOINT_LIMIT || input.legs.length > NAVLOG_LEG_LIMIT) {
    throw new Error(
      `Navlog export supports up to ${NAVLOG_WAYPOINT_LIMIT} waypoints and ${NAVLOG_LEG_LIMIT} legs. Split the route before exporting.`,
    );
  }
}

// The supplied SOP workbook is the source of truth. Only its worksheet input
// cells are changed; every other OOXML package part is preserved byte for byte.
export const NAVLOG_TEMPLATES = {
  VFR: {
    path: "VFR_NAVLOG.xlsx",
    sha256: "8528d2ee8deaa467893d67ef0b487048e51a07d2af815b5d4a0198779dd797c4",
  },
  CPL: {
    path: "IFR_NAVLOG.xlsx",
    sha256: "1aee21173bea012a7226382d0c53a050dec31a32ac8ddc49526f54e7527d31df",
  },
} as const;

const WORKSHEET_PATH = "xl/worksheets/sheet1.xml";

export async function readNavlogZipEntries(bytes: Uint8Array): Promise<ZipEntry[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let end = bytes.length - 22;
  const minEnd = Math.max(0, end - 65535);
  while (end >= minEnd && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < minEnd || end < 0 || end + 22 + view.getUint16(end + 20, true) !== bytes.length) {
    throw new Error("Invalid navlog template ZIP");
  }
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error("Invalid ZIP directory");
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const expectedCrc = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
    if ((flags & 1) || view.getUint32(local, true) !== 0x04034b50) {
      throw new Error("Unsupported navlog template ZIP entry: " + name);
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const compressed = bytes.subarray(start, start + compressedSize);
    let data: Uint8Array;
    if (method === 0) {
      data = compressed.slice();
    } else if (method === 8) {
      const stream = new Blob([toArrayBuffer(compressed)]).stream()
        .pipeThrough(new DecompressionStream("deflate-raw" as CompressionFormat));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else {
      throw new Error("Unsupported navlog ZIP compression: " + method);
    }
    if (data.length !== size || crc32(data) !== expectedCrc) {
      throw new Error("Corrupt navlog template entry: " + name);
    }
    entries.push({ name, data });
  }
  return entries;
}

type InputCells = Map<string, string | number>;

function getInputCells(input: NavlogExportInput): InputCells {
  const cpl = input.navlogType === "CPL";
  const cells: InputCells = new Map();
  const set = (ref: string, value: string | number | null | undefined) => {
    if (value == null || value === "") return;
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("Invalid navlog value for " + ref);
    }
    cells.set(ref, value);
  };
  input.waypoints.forEach((waypoint, i) => set("A" + (5 + i * 2), waypoint.label));
  input.legs.forEach((leg, i) => {
    const row = 6 + i * 2;
    set("F" + row, navlogMinutesText(leg.ete));
    set("G" + row, Math.round(leg.distance));
    if (cpl) {
      set("H" + row, threeDigits(leg.magneticHeading));
      set("I" + row, windVector(input, leg));
      set("J" + row, threeDigits(leg.magneticCourse));
      set("K" + row, leg.altitudeFt ? Math.round(leg.altitudeFt) : "");
      const msa = input.msaByLeg?.[i];
      if (msa != null) set("L" + row, Math.round(msa));
    } else {
      set("I" + row, threeDigits(leg.magneticCourse));
      set("K" + row, threeDigits(leg.trueCourse));
    }
  });
  if (!cpl) {
    // These are the top-left cells of F46:F47 and G46:H47 in the actual SOP.
    set("F46", navlogMinutesText(input.totalTime));
    set("G46", Math.round(input.totalDistance));
  }
  navlogFuelSummary(input).forEach((fuel, i) =>
    set((cpl ? "K" : "J") + ((cpl ? 44 : 49) + i), fuel.text),
  );
  return cells;
}

function patchWorksheet(xml: string, cells: InputCells) {
  const remaining = new Map(cells);
  // Match a complete cell element, preferring self-closing cells. The supplied
  // templates have explicitly styled, empty input cells. Refuse to overwrite
  // anything else, including formulas, labels and merged-cell followers.
  const result = xml.replace(/<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g,
    (original, emptyAttrs: string | undefined, fullAttrs: string | undefined, inner: string | undefined) => {
      const attrs = emptyAttrs ?? fullAttrs ?? "";
      const ref = /\br="([A-Z]+[0-9]+)"/.exec(attrs)?.[1];
      if (!ref || !remaining.has(ref)) return original;
      if (inner?.trim() || /\bt="/.test(attrs)) {
        throw new Error("SOP template input cell is not empty: " + ref);
      }
      const value = remaining.get(ref)!;
      remaining.delete(ref);
      if (typeof value === "number") {
        return "<c" + attrs + "><v>" + value + "</v></c>";
      }
      return "<c" + attrs + ' t="inlineStr"><is><t xml:space="preserve">' +
        xmlEscape(value) + "</t></is></c>";
    });
  if (remaining.size) throw new Error("Missing SOP input cells: " + [...remaining.keys()].join(", "));
  return result;
}

export async function buildNavlogXlsxBytes(input: NavlogExportInput, template: Uint8Array) {
  validateCapacity(input);
  const entries = await readNavlogZipEntries(template);
  const sheet = entries.find((entry) => entry.name === WORKSHEET_PATH);
  if (!sheet) throw new Error("SOP navlog worksheet missing");
  sheet.data = encoder.encode(patchWorksheet(new TextDecoder().decode(sheet.data), getInputCells(input)));
  return writeZip(entries);
}

export async function exportNavlogXlsx(input: NavlogExportInput) {
  validateCapacity(input);
  const type = input.navlogType ?? "VFR";
  const template = NAVLOG_TEMPLATES[type];
  const response = await fetch(import.meta.env.BASE_URL + template.path, { cache: "no-store" });
  if (!response.ok) throw new Error("Unable to load original " + type + " SOP navlog");
  const buffer = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== template.sha256) throw new Error("Original " + type + " SOP navlog template checksum mismatch");
  const xlsx = await buildNavlogXlsxBytes(input, new Uint8Array(buffer));
  const blob = new Blob([toArrayBuffer(xlsx)], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = type + "_NAVLOG_" + new Date().toISOString().slice(0, 10) + ".xlsx";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
