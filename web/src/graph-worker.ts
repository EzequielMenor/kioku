// Worker de la simulación del grafo: recibe nodos/enlaces y devuelve posiciones y velocidades tras cada paso.
import { settleSim, stepSim, type SimNode, type SimState } from "./graph-sim.ts";

interface InitMsg {
  type: "init"; gen: number; nodes: SimNode[]; edges: [number, number][]; alpha: number; still: number;
}
interface StepMsg { type: "step"; gen: number }
/** «Reducir movimiento»: simula hasta estabilizar y contesta una sola vez. */
interface SettleMsg { type: "settle"; gen: number }
interface WakeMsg { type: "wake"; gen: number; alpha: number }
interface PinMsg { type: "pin"; gen: number; i: number; pinned: boolean }
interface PlaceMsg { type: "place"; gen: number; i: number; x: number; y: number }
type Msg = InitMsg | StepMsg | SettleMsg | WakeMsg | PinMsg | PlaceMsg;

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
const scope = self as unknown as WorkerScope;

let state: SimState = { nodes: [], edges: [], alpha: 0, still: 0 };
let gen = 0;

scope.onmessage = (ev) => {
  const msg = ev.data as Msg;
  if (msg.type === "init") {
    gen = msg.gen;
    state = { nodes: msg.nodes.map((n) => ({ x: n.x, y: n.y, vx: n.vx, vy: n.vy, pinned: !!n.pinned })), edges: msg.edges, alpha: msg.alpha, still: msg.still ?? 0 };
    return;
  }
  if (msg.gen !== gen) return;
  if (msg.type === "wake") {
    state.alpha = Math.max(state.alpha, msg.alpha);
    state.still = 0;
    return;
  }
  if (msg.type === "pin") {
    const n = state.nodes[msg.i];
    if (!n) return;
    n.pinned = msg.pinned;
    if (msg.pinned) { n.vx = 0; n.vy = 0; }
    return;
  }
  if (msg.type === "place") {
    const n = state.nodes[msg.i];
    if (!n) return;
    n.x = msg.x; n.y = msg.y; n.vx = 0; n.vy = 0;
    return;
  }
  if (msg.type === "step" || msg.type === "settle") {
    if (msg.type === "settle") settleSim(state); else stepSim(state);
    const N = state.nodes;
    const out = new Float32Array(N.length * 4);
    for (let i = 0; i < N.length; i++) {
      const n = N[i];
      out[i * 4] = n.x; out[i * 4 + 1] = n.y; out[i * 4 + 2] = n.vx; out[i * 4 + 3] = n.vy;
    }
    scope.postMessage({ type: "state", gen, alpha: state.alpha, still: state.still, buf: out.buffer }, [out.buffer]);
  }
};
