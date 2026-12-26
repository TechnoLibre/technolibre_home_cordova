// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the Maps screen on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("@capacitor/geolocation", () => ({
    Geolocation: {
        requestPermissions: vi.fn(),
        watchPosition: vi.fn(async () => "w1"),
        clearWatch: vi.fn(async () => undefined),
    },
}));
vi.mock("../plugins/mapTilesPlugin", () => ({ MapTiles: { getRoot: vi.fn() } }));
vi.mock("@capacitor/app", () => ({
    App: { addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })) },
}));
vi.mock("../plugins/trackRecorderPlugin", () => ({
    TrackRecorder: {
        addListener: vi.fn(),
        status: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        readJournal: vi.fn(),
        ackJournal: vi.fn(),
    },
}));
vi.mock("../services/map/trackExport", () => ({
    shareTrackFile: vi.fn(),
    shareTrackText: vi.fn(),
    openTrackInMapApp: vi.fn(),
}));
/** The props of the map view at each of its renders, the last one last. */
const viewProps = vi.hoisted(() => [] as { follow: boolean; fitRequest: number; lines: { id: string; live?: boolean }[] }[]);
vi.mock("../components/map/map_view/map_view_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class MapViewComponent extends Component {
        static template = xml`<div class="map-view-stub" t-att-data-render="record()"/>`;
        record(): string {
            viewProps.push({ follow: this.props.follow, fitRequest: this.props.fitRequest, lines: this.props.lines });
            return String(viewProps.length);
        }
    }
    return { MapViewComponent };
});
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});

import { EventBus, mount } from "@odoo/owl";
import { TrackRecorder } from "../plugins/trackRecorderPlugin";
import { MapComponent } from "../components/map/map_component";
import { Events } from "../constants/events";

type Mock = ReturnType<typeof vi.fn>;
const recorder = TrackRecorder as unknown as Record<"addListener" | "status" | "start" | "readJournal" | "ackJournal", Mock>;

/** What the test reads and lays on the mounted screen. */
interface MountedMap {
    __owl__: { app: { destroy(): void } };
    source: unknown;
    style: unknown;
    state: { viewVersion: number; follow: boolean };
    onUserPan(): void;
}
const mountMap = mount as unknown as (C: unknown, target: HTMLElement, config: unknown) => Promise<MountedMap>;

/** The entry the recorder records, as the notification names it. */
const LIVE = "3f2b6c1e-9a4d-4e8b-b1c2-0d5e6f7a8b9c";
/** A finished track of the same note, stored. */
const OLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

let host: HTMLElement;
let app: { destroy(): void } | null;

/** The names of the pressed items of the track list. */
const pressed = () => [...host.querySelectorAll<HTMLButtonElement>(".map-component__track")]
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.querySelector(".map-component__track-name")!.textContent);

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

const point = (seq: number) => ({ seq, t: seq * 1000, lat: 46 + seq / 1e4, lon: -71, alt: null, acc: 5, speed: null, segment: 0 });

const note = {
    id: "n1",
    title: "Trace",
    entries: [{
        id: LIVE,
        type: "track",
        params: {
            name: "Trace", state: "recording", startedAt: 1, endedAt: null, distanceM: 0,
            elapsedS: 0, movingS: 0, pointCount: 2, bbox: null,
        },
    }, {
        id: OLD,
        type: "track",
        params: {
            name: "Avant", state: "done", startedAt: 0, endedAt: 1, distanceM: 0,
            elapsedS: 0, movingS: 0, pointCount: 2, bbox: null,
        },
    }],
};

/** Mounts the Maps screen as the router shows `path`, the recorder recording LIVE. */
async function mountAt(path: string) {
    window.history.replaceState({}, "", path);
    const entryId = path.startsWith("/map/track/") ? path.slice("/map/track/".length) : null;
    const env = {
        router: { getRouteParams: () => new Map(entryId ? [["entryId", entryId]] : []) },
        mapStore: {
            getActiveSourceId: vi.fn(async () => "osm"),
            listSources: vi.fn(async () => {
                throw new Error("no sources");
            }),
        },
        noteService: { getNotes: vi.fn(async () => [note]), crud: { edit: vi.fn(async () => true) } },
        trackStore: { listPoints: vi.fn(async () => [point(1), point(2)]), appendPoints: vi.fn(async () => undefined) },
        eventBus: new EventBus(),
    };
    const c = await mountMap(MapComponent, host, { props: {}, env });
    app = { destroy: () => c.__owl__.app.destroy() };
    // The map view needs a source and a style; the test lays them as loadSource would
    c.source = { id: "osm" };
    c.style = {};
    for (let i = 0; i < 6; i++) await flush();
    c.state.viewVersion++;
    for (let i = 0; i < 2; i++) await flush();
    return { c, env };
}

beforeEach(() => {
    const store = new Map([["app_lang", "fr"]]);
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    });
    viewProps.length = 0;
    recorder.addListener.mockReset().mockResolvedValue({ remove: vi.fn(async () => undefined) });
    recorder.status.mockReset().mockResolvedValue({ state: "recording", entryId: LIVE, seq: 2, distanceM: 0 });
    recorder.start.mockReset();
    recorder.readJournal.mockReset().mockResolvedValue({ points: [] });
    recorder.ackJournal.mockReset().mockResolvedValue(undefined);
    host = document.createElement("div");
    document.body.appendChild(host);
    app = null;
});

afterEach(() => {
    app?.destroy();
    host.remove();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
});

describe("Maps screen opened by the track notification", () => {
    it("shows the live track, selected and fitted rather than followed", async () => {
        const { env } = await mountAt(`/map/track/${LIVE}`);
        const last = viewProps[viewProps.length - 1];
        expect(last.follow).toBe(false);
        expect(last.lines).toEqual([expect.objectContaining({ id: `live-${LIVE}`, live: true })]);
        expect(pressed()).toEqual(["Trace"]);
        // the stored points of the live entry make the line; the recording goes on, none starts
        expect(env.trackStore.listPoints).toHaveBeenCalledWith(LIVE);
        expect(recorder.start).not.toHaveBeenCalled();
        expect(host.querySelector(".map-component__live")).not.toBeNull();
    });

    it("the session opens before the track is selected, so the live line is not drawn twice", async () => {
        await mountAt(`/map/track/${LIVE}`);
        for (const p of viewProps) {
            expect(p.lines.filter((l) => l.id === `track-${LIVE}`)).toEqual([]);
        }
    });

    it("a track that finished meanwhile shows as a stored track", async () => {
        recorder.status.mockResolvedValue({ state: "idle", entryId: null, seq: 0, distanceM: 0 });
        await mountAt(`/map/track/${LIVE}`);
        const last = viewProps[viewProps.length - 1];
        expect(last.follow).toBe(false);
        expect(last.lines).toEqual([expect.objectContaining({ id: `track-${LIVE}` })]);
    });

    it("a tap while the map shows a stored track selects the live track and fits it, in place", async () => {
        const { c, env } = await mountAt("/map");
        const screen = host.querySelector(".map-component");
        const [, oldItem] = host.querySelectorAll<HTMLButtonElement>(".map-component__track");
        oldItem.click();
        for (let i = 0; i < 3; i++) await flush();
        expect(pressed()).toEqual(["Avant"]);
        const before = viewProps[viewProps.length - 1];
        expect(before.lines.map((l) => l.id)).toEqual([`track-${OLD}`, `live-${LIVE}`]);

        env.eventBus.trigger(Events.MAP_SHOW_TRACK, { entryId: LIVE });
        for (let i = 0; i < 3; i++) await flush();
        expect(pressed()).toEqual(["Trace"]);
        const last = viewProps[viewProps.length - 1];
        expect(last.lines).toEqual([expect.objectContaining({ id: `live-${LIVE}`, live: true })]);
        expect(last.follow).toBe(false);
        expect(last.fitRequest).toBe(before.fitRequest + 1);
        // the same screen: neither mounted again nor listening twice, and the recording goes on
        expect(host.querySelector(".map-component")).toBe(screen);
        expect(c.state.viewVersion).toBeGreaterThan(0);
        expect(recorder.addListener).toHaveBeenCalledTimes(2);
        expect(recorder.status).toHaveBeenCalledTimes(1);
        expect(recorder.start).not.toHaveBeenCalled();
    });

    it("a tap on the live track's own screen, panned away, fits its line once more", async () => {
        const { c, env } = await mountAt(`/map/track/${LIVE}`);
        c.onUserPan();
        await flush();
        const before = viewProps[viewProps.length - 1];
        env.eventBus.trigger(Events.MAP_SHOW_TRACK, { entryId: LIVE });
        for (let i = 0; i < 3; i++) await flush();
        const last = viewProps[viewProps.length - 1];
        expect(last.lines.map((l) => l.id)).toEqual([`live-${LIVE}`]);
        expect(last.fitRequest).toBe(before.fitRequest + 1);
        expect(pressed()).toEqual(["Trace"]);
        expect(recorder.start).not.toHaveBeenCalled();
    });

    it("the screen stops listening once it is gone", async () => {
        const { env } = await mountAt("/map");
        const count = viewProps.length;
        app?.destroy();
        app = null;
        env.eventBus.trigger(Events.MAP_SHOW_TRACK, { entryId: LIVE });
        for (let i = 0; i < 2; i++) await flush();
        expect(viewProps.length).toBe(count);
    });
});
