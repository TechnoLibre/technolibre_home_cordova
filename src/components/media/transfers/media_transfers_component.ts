import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { getCurrentLocale, t } from "../../../i18n";
import { HeadingComponent } from "../../heading/heading_component";
import { FINISHED_STATES, mediaSyncAvailable, type JobState, type TransferJobInfo } from "../../../plugins/mediaSyncPlugin";
import type { MediaOdooEvent } from "../../../services/media/odoo/mediaOdooService";
import { gib, jobStateText, spaceText } from "../../../services/media/odoo/mediaOdooText";

export interface TransferBatch {
    batchId: string;
    direction: "up" | "down";
    albumName: string;
    server: string;
    done: number;
    skipped: number;
    failed: number;
    total: number;
    bytes: number;
    confirmed: number;
    state: JobState;
    reason: string | null;
    extra: { used?: number; quota?: number };
}

const PAUSABLE: readonly JobState[] = ["queued", "running", "interrupted", "waiting_network", "verifying"];
const RESUMABLE: readonly JobState[] = ["paused", "no_space", "denied", "time_limit", "key_needed", "interrupted"];
const RETRYABLE: readonly JobState[] = ["quota_exceeded", "server_full"];
const RETRY_REASONS = ["unreachable", "no_route", "database_mismatch", "http_refused"];

function finished(j: TransferJobInfo): boolean {
    return FINISHED_STATES.includes(j.state);
}

function num(v: unknown): number | undefined {
    return typeof v === "number" ? v : undefined;
}

/**
 * The jobs grouped by batch, in the order of their first job. A batch's
 * state, reason and figures are its first unfinished job's, else done;
 * bytes sum its known sizes and confirmed the bytes already moved (a done
 * file counts whole).
 */
export function batchesOf(jobs: TransferJobInfo[]): TransferBatch[] {
    const order: string[] = [];
    const groups = new Map<string, TransferJobInfo[]>();
    for (const j of jobs) {
        if (!groups.has(j.batchId)) {
            groups.set(j.batchId, []);
            order.push(j.batchId);
        }
        groups.get(j.batchId)?.push(j);
    }
    return order.map((batchId) => {
        const list = groups.get(batchId) ?? [];
        const first = list[0];
        const open = list.find((j) => !finished(j));
        let bytes = 0;
        let confirmed = 0;
        for (const j of list) {
            if (j.size > 0) bytes += j.size;
            if (j.state === "done") confirmed += Math.max(j.size, 0);
            else if (!finished(j)) confirmed += j.confirmed;
        }
        const extra = open?.extra ?? {};
        return {
            batchId,
            direction: first.direction,
            albumName: first.albumName ?? "",
            server: first.server,
            done: list.filter((j) => j.state === "done").length,
            skipped: list.filter((j) => j.state === "skipped").length,
            failed: list.filter((j) => j.state === "failed").length,
            total: list.length,
            bytes,
            confirmed,
            state: open?.state ?? "done",
            reason: open?.reason ?? null,
            extra: { used: num(extra.used), quota: num(extra.quota) },
        };
    });
}

interface TransfersState {
    phase: "loading" | "android_only" | "removed" | "ready";
    jobs: TransferJobInfo[];
    refused: string[];
    confirm: string | null;
    status: string;
}

function warn(what: string, e: unknown): void {
    console.warn(`[media odoo] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

/**
 * Media › « Transferts » (`/media/transfers`): each album sent to or
 * downloaded from Odoo, as one batch of files, with its files, bytes and
 * why it waits (Wi-Fi, pairing key, full space, folder access, Android's
 * daily limit), the used and quota of a full space, and pause, resume,
 * retry and cancel (asked first). A pairing key Odoo refused and the app
 * could not renew says to pair the device again. Progress events move the
 * bars without reading the jobs again; a state change or a batch's end
 * reads them again. Finished batches can be cleared.
 */
export class MediaTransfersComponent extends EnhancedComponent {
    static components = { HeadingComponent };

    static template = xml`
      <div class="media-odoo" id="media-transfers">
        <HeadingComponent title="t('media.odoo.transfers.title')" breadcrumbs="breadcrumbs"/>

        <p t-if="state.phase === 'android_only'" class="media-odoo__note" t-esc="t('media.android_only')"/>
        <p t-elif="state.phase === 'removed'" id="media-odoo-removed" class="media-odoo__note" t-esc="t('media.odoo.removed')"/>
        <t t-elif="state.phase === 'ready'">
          <p id="media-transfers-status" class="media-odoo__status" role="status" t-esc="state.status"/>
          <p t-if="!batches.length" class="media-odoo__note" t-esc="t('media.odoo.transfers.none')"/>
          <ul class="media-odoo__list">
            <li t-foreach="batches" t-as="b" t-key="b.batchId" t-att-id="'media-transfer-' + b.batchId" class="media-odoo__batch">
              <strong t-esc="titleOf(b)"/>
              <span class="media-odoo__where" t-esc="countsOf(b)"/>
              <progress t-att-max="b.bytes || 1" t-att-value="b.confirmed"/>
              <span class="media-odoo__label" t-esc="stateOf(b)"/>
              <div class="media-odoo__actions">
                <button t-if="pausable(b)" type="button" class="media-odoo__btn" t-att-id="'media-transfer-' + b.batchId + '-pause'"
                        t-on-click="() => this.onPause(b)" t-esc="t('media.odoo.native.pause')"/>
                <button t-if="resumable(b)" type="button" class="media-odoo__btn" t-att-id="'media-transfer-' + b.batchId + '-resume'"
                        t-on-click="() => this.onResume(b)" t-esc="t('media.odoo.native.resume')"/>
                <button t-if="retryable(b)" type="button" class="media-odoo__btn" t-att-id="'media-transfer-' + b.batchId + '-retry'"
                        t-on-click="() => this.onRetry(b)" t-esc="t('media.odoo.transfers.retry')"/>
                <button t-if="b.state !== 'done'" type="button" class="media-odoo__btn" t-att-id="'media-transfer-' + b.batchId + '-cancel'"
                        t-on-click="() => this.onAskCancel(b)" t-esc="t('media.odoo.native.cancel')"/>
                <button t-if="clearable(b)" type="button" class="media-odoo__btn" t-att-id="'media-transfer-' + b.batchId + '-clear'"
                        t-on-click="() => this.onClear(b)" t-esc="t('media.odoo.transfers.clear')"/>
              </div>
            </li>
          </ul>
          <div t-if="state.confirm" class="media-odoo__confirm" role="alertdialog" aria-labelledby="media-transfer-cancel-text">
            <p id="media-transfer-cancel-text" t-esc="t('media.odoo.transfers.cancel_confirm')"/>
            <div class="media-odoo__actions">
              <button type="button" id="media-transfer-cancel-keep" class="media-odoo__btn" t-on-click="onKeep"
                      t-esc="t('media.odoo.transfers.keep')"/>
              <button type="button" id="media-transfer-cancel-confirm" class="media-odoo__btn media-odoo__btn--primary"
                      t-on-click="onCancel" t-esc="t('media.odoo.native.cancel')"/>
            </div>
          </div>
        </t>
      </div>
    `;

    declare state: TransfersState;
    readonly t = t;
    private mounted = false;
    private readonly onEvent = (e: MediaOdooEvent) => this.event(e);

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: t("nav.home"), url: "/" },
            { label: t("media.title"), url: "/media" },
        ];
    }

    get batches(): TransferBatch[] {
        return batchesOf(this.state.jobs);
    }

    titleOf(b: TransferBatch): string {
        return t(b.direction === "up" ? "media.odoo.native.sending" : "media.odoo.native.receiving", { album: b.albumName });
    }

    countsOf(b: TransferBatch): string {
        const lang = getCurrentLocale();
        return t("media.odoo.transfers.counts", {
            done: b.done, total: b.total, skipped: b.skipped, failed: b.failed,
            moved: gib(b.confirmed, lang), bytes: gib(b.bytes, lang),
        });
    }

    stateOf(b: TransferBatch): string {
        if (b.state === "key_needed" && this.state.refused.includes(b.server)) return t("media.odoo.key_refused");
        if ((b.state === "quota_exceeded" || b.state === "server_full") && b.extra.used !== undefined && b.extra.quota !== undefined) {
            return t("media.odoo.transfers.full", {
                text: t(`media.odoo.native.${b.state}`),
                space: spaceText({ used: b.extra.used, quota: b.extra.quota }, getCurrentLocale()),
            });
        }
        if (b.state === "quota_exceeded" || b.state === "server_full") return t(`media.odoo.native.${b.state}`);
        return jobStateText(b.state, b.reason);
    }

    pausable(b: TransferBatch): boolean {
        return PAUSABLE.includes(b.state);
    }

    resumable(b: TransferBatch): boolean {
        return RESUMABLE.includes(b.state);
    }

    retryable(b: TransferBatch): boolean {
        if (RETRYABLE.includes(b.state)) return true;
        return this.state.jobs.some((j) => j.batchId === b.batchId && j.state === "failed" && RETRY_REASONS.includes(j.reason ?? ""));
    }

    clearable(b: TransferBatch): boolean {
        return b.done + b.skipped + b.failed > 0;
    }

    setup() {
        this.state = useState<TransfersState>({ phase: "loading", jobs: [], refused: [], confirm: null, status: "" });
        onMounted(() => {
            this.mounted = true;
            void this.start();
        });
        onWillUnmount(() => {
            this.mounted = false;
            this.mediaOdoo?.listeners.delete(this.onEvent);
        });
    }

    private async start(): Promise<void> {
        if (!mediaSyncAvailable()) {
            this.state.phase = "android_only";
            return;
        }
        if (!(await this.mediaOdoo.nativeAvailable())) {
            this.state.phase = "removed";
            return;
        }
        this.mediaOdoo.listeners.add(this.onEvent);
        this.state.phase = "ready";
        await this.load();
    }

    private async load(): Promise<void> {
        try {
            const jobs = await this.mediaOdoo.jobs();
            if (this.mounted) this.state.jobs = jobs;
        } catch (e) {
            warn("read jobs", e);
            this.state.status = t("media.odoo.failed");
        }
    }

    private event(e: MediaOdooEvent): void {
        if (!this.mounted) return;
        if (e.kind === "progress") {
            const j = this.state.jobs.find((x) => x.id === e.data.jobId);
            if (j) {
                j.confirmed = e.data.confirmed;
                j.state = e.data.state;
                if (e.data.size > 0) j.size = e.data.size;
            } else {
                void this.load();
            }
        } else if (e.kind === "key") {
            if (e.data.refused && !this.state.refused.includes(e.data.server)) this.state.refused.push(e.data.server);
        } else if (e.kind === "state" || e.kind === "batch" || e.kind === "removed") {
            void this.load();
        }
    }

    private async act(what: string, run: () => Promise<void>): Promise<void> {
        this.state.status = "";
        try {
            await run();
        } catch (e) {
            warn(what, e);
            this.state.status = t("media.odoo.failed");
        }
        await this.load();
    }

    onPause(b: TransferBatch): Promise<void> {
        return this.act("pause", () => this.mediaOdoo.pause(b.batchId));
    }

    onResume(b: TransferBatch): Promise<void> {
        this.state.refused = this.state.refused.filter((s) => s !== b.server);
        return this.act("resume", () => this.mediaOdoo.resume(b.batchId, b.server));
    }

    onRetry(b: TransferBatch): Promise<void> {
        return this.act("retry", () => this.mediaOdoo.retry(b.batchId, b.server));
    }

    onAskCancel(b: TransferBatch): void {
        this.state.confirm = b.batchId;
    }

    onKeep(): void {
        this.state.confirm = null;
    }

    onCancel(): Promise<void> {
        const batchId = this.state.confirm;
        this.state.confirm = null;
        if (!batchId) return Promise.resolve();
        return this.act("cancel", () => this.mediaOdoo.cancel(batchId));
    }

    onClear(b: TransferBatch): Promise<void> {
        return this.act("clear", () => this.mediaOdoo.clearFinished(b.batchId));
    }
}
