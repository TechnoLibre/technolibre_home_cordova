import { onWillDestroy, onWillUpdateProps, useState, useRef, onMounted, onPatched, xml } from "@odoo/owl";

import { Capacitor } from "@capacitor/core";
import { Camera } from "@capacitor/camera";
import { ScreenOrientation } from "@capacitor/screen-orientation";
import { SafeArea } from "capacitor-plugin-safe-area";
import { VideoRecorder, VideoRecorderCamera, VideoRecorderPreviewFrame, VideoRecorderQuality } from "@capacitor-community/video-recorder";
import type { PluginListenerHandle } from "@capacitor/core";

import { EnhancedComponent } from "../../js/enhancedComponent";
import { Events } from "../../constants/events";
import { VideoNotSupportedOnWebError } from "../../js/errors";
import { OcrPlugin } from "../../plugins/ocrPlugin";
import { KeepAwakePlugin } from "../../plugins/keepAwakePlugin";
import { VideoRecordSession } from "../../services/videoRecordSession";
import { deckRecordingMayStart } from "../../services/note/autoRecord";
import type { TextBlock } from "../../plugins/ocrPlugin";

import CloseIcon from "../../assets/icon/close.svg";
import FlipCameraAndroidIcon from "../../assets/icon/flip_camera_android.svg";

export class VideoCameraComponent extends EnhancedComponent {
    // Module-level constants exposed to the static template so the xml`...`
    // literal stays interpolation-free and AOT-precompilable.
    closeIcon = CloseIcon;
    flipCameraAndroidIcon = FlipCameraAndroidIcon;

	static template = xml`
		<div id="video-camera-component">
			<!-- OCR text-highlight canvas — always in DOM, drawn only when AI is active -->
			<canvas t-ref="ocr-canvas" id="video-camera__ocr-canvas" />

			<section id="video-camera__top-controls">
				<button
					id="video-camera__ai-toggle"
					t-att-class="{ 'ai-active': state.isAiActive }"
					t-on-click.stop.prevent="toggleAi"
					t-att-title="t('button.ai_text_detection')"
				>
					<span class="ai-icon">◉</span>
					<span class="ai-label">IA</span>
				</button>
			</section>
			<section id="video-camera__bottom-controls">
				<button id="video-camera__close-camera" t-on-click.stop.prevent="closeCamera">
					<img t-att-src="closeIcon" />
				</button>
				<button
					id="video-camera__record"
					t-att-class="{
						'recording': state.isRecording
					}"
					t-on-click.stop.prevent="onRecordButtonClick"
				>
				</button>
				<button id="video-camera__flip-camera" t-on-click.stop.prevent="flipCamera">
					<img t-att-src="flipCameraAndroidIcon" />
				</button>
			</section>
		</div>
	`;

	// ── Canvas ref & OCR state ────────────────────────────────────────────────

	private canvasRef = useRef<HTMLCanvasElement>("ocr-canvas");
	private ocrListener: PluginListenerHandle | null = null;
	private lastBlocks: TextBlock[] = [];
	private session = new VideoRecordSession(VideoRecorder, KeepAwakePlugin);
	/** The orientationchange listener, kept to be removed when the screen closes. */
	private onOrientationChange = () => this.handleResize();
	/** STREAMDECK_STOP_RECORDING: a video stop ends the recording, as the record button does. */
	private onDeckStop = (e: Event) => {
		const kind = (e as CustomEvent<{ kind?: unknown } | undefined>).detail?.kind;
		if (kind !== "video") return;
		if (this.state.isRecording) {
			void this.onRecordButtonClick();
		} else if (this.autoPending) {
			// Stopped before it started: nothing records, the camera stays open
			this.autoPending = false;
			this.announce(false);
		}
	};
	/** A recording was announced to the Stream Deck (NOTE_RECORDING) and its end not yet. */
	private announced = false;
	/** The Stream Deck asked for a recording that does not run yet (autoRecord). */
	private autoPending = false;
	/** The camera finished opening: a recording asked from then on starts at once. */
	private opened = false;
	/** The camera closed: nothing asked of it starts any more. */
	private closed = false;

	// ── Lifecycle ─────────────────────────────────────────────────────────────

	setup() {
		this.state = useState({ isRecording: false, isAiActive: false });
		if (this.props.autoRecord === true) this.askRecording();
		void this.open();
		this.listenForEvents();

		// The camera already open, the Stream Deck's video key gives it a new entry to record
		onWillUpdateProps((next) => {
			if (next.autoRecord !== true || next.entryId === this.props.entryId) return;
			this.askRecording();
			if (this.opened) Promise.resolve().then(() => this.startAsked());
		});

		onMounted(() => this.setupCanvas());
		onPatched(() => this.redrawCanvas());
		onWillDestroy(() => this.cleanup());
	}

	// ── Public methods ────────────────────────────────────────────────────────

	async flipCamera() {
		await VideoRecorder.flipCamera();
	}

	async onRecordButtonClick() {
		if (!this.state.isRecording) {
			// The button turns red at once, and back if the camera is not open yet
			this.state.isRecording = true;
			this.state.isRecording = await this.session.start();
			if (this.state.isRecording) this.announce(true);
		} else {
			this.state.isRecording = false;
			this.announce(false);
			await this.stopRecording();
		}
	}

	async toggleAi() {
		if (this.state.isAiActive) {
			await this.stopAi();
		} else {
			await this.startAi();
		}
	}

	async closeCamera() {
		this.closed = true;
		this.autoPending = false;
		this.announce(false);
		await this.stopAi();
		await this.session.destroy();
		this.eventBus.trigger(Events.CLOSE_CAMERA, { entryId: this.props.entryId });
	}

	/**
	 * Opens the camera once its permission is granted. A screen closed
	 * meanwhile (closed) opens nothing: the session's destroy already ran,
	 * and nothing would release a camera opened after it. Closed once
	 * the session's initialize is sent, the destroy that follows releases
	 * it (VideoRecordSession).
	 */
	async initializeVideoRecorder() {
		if (Capacitor.getPlatform() === "web") {
			throw new VideoNotSupportedOnWebError();
		}

		const { camera } = await Camera.requestPermissions({ permissions: ["camera"] });
		if (this.closed) return;
		if (camera !== "granted") {
			await this.closeCamera();
			return;
		}

		const previewFrames: Array<VideoRecorderPreviewFrame> = await this.getPreviewFrames();
		if (this.closed) return;

		await this.session.initialize({
			camera: VideoRecorderCamera.BACK,
			quality: VideoRecorderQuality.HIGHEST,
			previewFrames
		});
	}

	// ── Private: recording ────────────────────────────────────────────────────

	/**
	 * Opens the camera, then starts the recording the Stream Deck asked
	 * for (askRecording); a camera that did not open (permission refused)
	 * records nothing.
	 */
	private async open() {
		try {
			await this.initializeVideoRecorder();
		} catch (e) {
			console.warn("[camera] open:", e);
		}
		this.opened = true;
		await this.startAsked();
	}

	/**
	 * The Stream Deck's video key asks for a recording (the autoRecord
	 * prop). The deck's key is a stop key from the request on, while the
	 * camera opens too, so a second press stops instead of adding an
	 * entry; a press then cancels the recording before it starts.
	 */
	private askRecording() {
		if (this.state.isRecording) return;
		this.autoPending = true;
		this.announce(true);
	}

	/**
	 * Starts the recording asked for, once, unless the screen closed or
	 * deckRecordingMayStart does not hold; one that does not start gives
	 * the deck's key back.
	 */
	private async startAsked() {
		if (!this.autoPending) return;
		this.autoPending = false;
		if (!this.closed && !this.state.isRecording && deckRecordingMayStart()) {
			try {
				await this.onRecordButtonClick();
			} catch (e) {
				this.state.isRecording = false;
				console.warn("[camera] deck recording start:", e);
			}
		}
		if (!this.state.isRecording) this.announce(false);
	}

	/** Tells the Stream Deck a video recording runs or ended, each once (NOTE_RECORDING). */
	private announce(active: boolean) {
		if (this.announced === active) return;
		this.announced = active;
		this.eventBus.trigger(Events.NOTE_RECORDING, { kind: "video", active });
	}

	private async stopRecording() {
		const result = await this.session.stop();
		if (result) {
			this.eventBus.trigger(Events.SET_VIDEO_RECORDING, {
				entryId: this.props.entryId,
				path: result.videoUrl
			});
		}
		await this.closeCamera();
	}

	// ── Private: AI / OCR ────────────────────────────────────────────────────

	private async startAi() {
		if (!Capacitor.isNativePlatform()) return;
		this.state.isAiActive = true;
		this.lastBlocks = [];

		this.ocrListener = await OcrPlugin.addListener("textDetected", (data) => {
			this.lastBlocks = data.blocks;
			this.drawBlocks(data.blocks);
		});

		await OcrPlugin.startScan({ intervalMs: 900 });
	}

	private async stopAi() {
		this.state.isAiActive = false;
		this.lastBlocks = [];
		this.clearCanvas();

		if (this.ocrListener) {
			await this.ocrListener.remove();
			this.ocrListener = null;
		}

		if (Capacitor.isNativePlatform()) {
			await OcrPlugin.stopScan();
		}
	}

	private async cleanup() {
		this.closed = true;
		this.autoPending = false;
		window.removeEventListener("orientationchange", this.onOrientationChange);
		this.eventBus.removeEventListener(Events.STREAMDECK_STOP_RECORDING, this.onDeckStop);
		this.announce(false);
		await this.stopAi();
		await this.session.destroy();
	}

	// ── Private: canvas drawing ───────────────────────────────────────────────

	private setupCanvas() {
		const canvas = this.canvasRef.el;
		if (!canvas) return;
		this.resizeCanvas(canvas);
	}

	private redrawCanvas() {
		if (!this.state.isAiActive || this.lastBlocks.length === 0) return;
		this.drawBlocks(this.lastBlocks);
	}

	private resizeCanvas(canvas: HTMLCanvasElement) {
		// Use physical pixels for crisp rendering on high-DPI screens
		const dpr = window.devicePixelRatio || 1;
		canvas.width  = window.innerWidth  * dpr;
		canvas.height = window.innerHeight * dpr;
		canvas.style.width  = `${window.innerWidth}px`;
		canvas.style.height = `${window.innerHeight}px`;
	}

	private clearCanvas() {
		const canvas = this.canvasRef.el;
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
	}

	private drawBlocks(blocks: TextBlock[]) {
		const canvas = this.canvasRef.el;
		if (!canvas) return;

		this.resizeCanvas(canvas);
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		const W = canvas.width;
		const H = canvas.height;

		ctx.clearRect(0, 0, W, H);

		for (const block of blocks) {
			const x = block.x * W;
			const y = block.y * H;
			const w = block.width  * W;
			const h = block.height * H;

			// Semi-transparent yellow highlight
			ctx.fillStyle = "rgba(255, 220, 0, 0.25)";
			ctx.fillRect(x, y, w, h);

			// Gold border
			ctx.strokeStyle = "rgba(255, 200, 0, 0.9)";
			ctx.lineWidth = 2 * (window.devicePixelRatio || 1);
			ctx.strokeRect(x, y, w, h);

			// Label background
			const fontSize = Math.max(11, 11 * (window.devicePixelRatio || 1));
			const labelH   = fontSize + 6;
			const labelW   = Math.min(w, 280 * (window.devicePixelRatio || 1));
			ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
			ctx.fillRect(x, y - labelH, labelW, labelH);

			// Label text
			ctx.fillStyle = "#ffe066";
			ctx.font      = `${fontSize}px sans-serif`;
			const label   = block.text.length > 40 ? block.text.slice(0, 40) + "…" : block.text;
			ctx.fillText(label, x + 3, y - 4);
		}
	}

	// ── Private: misc ─────────────────────────────────────────────────────────

	private listenForEvents() {
		window.addEventListener("orientationchange", this.onOrientationChange);
		this.eventBus.addEventListener(Events.STREAMDECK_STOP_RECORDING, this.onDeckStop);
	}

	/**
	 * Reopens the camera with frames for the new orientation. A recording in
	 * progress keeps its camera: destroying it would lose the file.
	 */
	private async handleResize() {
		if (this.session.isRecording) return;
		await this.session.destroy();
		await this.initializeVideoRecorder();
	}

	private async getPreviewFrames(): Promise<Array<VideoRecorderPreviewFrame>> {
		const dimensions = this.getDimensions();
		const orientation = await ScreenOrientation.orientation();
		const type: OrientationType = orientation.type;
		const topSafeArea = await this.getTopSafeArea();

		let width, height, x, y;

		if (type === "portrait-primary" || type === "portrait-secondary") {
			width  = dimensions.screenWidth;
			height = dimensions.screenHeight;
			x = 0;
			y = topSafeArea;
		} else {
			width  = dimensions.screenHeight;
			height = dimensions.screenWidth;
			x = width / 2;
			y = topSafeArea;
		}

		const back: VideoRecorderPreviewFrame = {
			id: "back",
			stackPosition: "back",
			width,
			height,
			x,
			y,
			borderRadius: 0
		};

		return [back];
	}

	private getDimensions(): Record<string, any> {
		return { screenWidth: window.innerWidth, screenHeight: window.innerHeight };
	}

	private async getTopSafeArea(): Promise<number> {
		const result = await SafeArea.getSafeAreaInsets();
		return result.insets.top;
	}
}
