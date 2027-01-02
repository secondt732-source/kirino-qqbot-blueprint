import * as THREE from "three";
import {
  computeBoundsTree,
  disposeBoundsTree,
  computeBatchedBoundsTree,
  disposeBatchedBoundsTree,
  acceleratedRaycast,
  MeshBVHHelper,
  StaticGeometryGenerator,
} from "three-mesh-bvh";
// import { GenerateMeshBVHWorker } from "@/workers/bvh/GenerateMeshBVHWorker";
import { WorkerBase } from "@/workers/bvh/utils/WorkerBase";
// Temp Disable : WebXR
// import {
//     BatchedParticleRenderer,
//     QuarksLoader,
//     QuarksUtil,
// } from 'three.quarks';

import { VRMHumanBoneName } from "@pixiv/three-vrm";
import GUI from "lil-gui";
import Stats from "stats.js";

import { OrbitControls } from "three/examples/jsm/controls/OrbitControls";
import { InteractiveGroup } from "three/examples/jsm/interactive/InteractiveGroup.js";
import { HTMLMesh } from "three/examples/jsm/interactive/HTMLMesh.js";

import { loadVRMAnimation } from "@/lib/VRMAnimation/loadVRMAnimation";
import { loadMixamoAnimation } from "@/lib/VRMAnimation/loadMixamoAnimation";
import { config } from "@/utils/config";

import { XRControllerModelFactory } from "./XRControllerModelFactory";
import { XRHandModelFactory } from "./XRHandModelFactory";
import { Model } from "./model";
import { Room } from "./room";
import {
  CameraPresetName,
  DEFAULT_ROOM_ANCHORS_V2,
  RoomAnchorsV2,
  TimeAtmosphereMode,
  WindowSkyMood,
  computeWindowSkyUvs,
  loadRoomAnchorsV2,
  mapTimeModeToWindowSky,
  resolveGiftSlotAnchors,
} from "./roomAnchorsV2";

// Add the extension functions
THREE.Mesh.prototype.raycast = acceleratedRaycast;
THREE.BatchedMesh.prototype.raycast = acceleratedRaycast;

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;

THREE.BatchedMesh.prototype.computeBoundsTree = computeBatchedBoundsTree;
THREE.BatchedMesh.prototype.disposeBoundsTree = disposeBatchedBoundsTree;

const joints: string[] = [
  "wrist",
  "thumb-metacarpal",
  "thumb-phalanx-proximal",
  "thumb-phalanx-distal",
  "thumb-tip",
  "index-finger-metacarpal",
  "index-finger-phalanx-proximal",
  "index-finger-phalanx-intermediate",
  "index-finger-phalanx-distal",
  "index-finger-tip",
  "middle-finger-metacarpal",
  "middle-finger-phalanx-proximal",
  "middle-finger-phalanx-intermediate",
  "middle-finger-phalanx-distal",
  "middle-finger-tip",
  "ring-finger-metacarpal",
  "ring-finger-phalanx-proximal",
  "ring-finger-phalanx-intermediate",
  "ring-finger-phalanx-distal",
  "ring-finger-tip",
  "pinky-finger-metacarpal",
  "pinky-finger-phalanx-proximal",
  "pinky-finger-phalanx-intermediate",
  "pinky-finger-phalanx-distal",
  "pinky-finger-tip",
];

const amicaBones: VRMHumanBoneName[] = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",

  "head",
  "leftEye",
  "rightEye",
  "jaw",

  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "leftToes",

  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
  "rightToes",

  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",

  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
];

/**
 * three.jsを使った3Dビューワー
 *
 * setup()でcanvasを渡してから使う
 */
export class Viewer {
  public isReady: boolean = false;
  public model?: Model;
  public modelUrl = "";
  private modelRequest = 0;
  private loadingModel?: { url: string; ready: Promise<boolean> };
  private loadingRoom?: { url: string; ready: Promise<void> };
  private motionRequest = 0;
  public room?: Room;
  private roomVersion: "legacy" | "v1" | "v2" = "legacy";
  private petMode = false;
  public roomAnchors: RoomAnchorsV2 | null = null;
  private roomTimeMode: TimeAtmosphereMode = "auto";
  private currentWindowSky: WindowSkyMood = "day";
  private lampOnState = true;
  private curtainOpenState = true;
  private curtainProgress = 1;
  private curtainTarget = 1;
  private pcScreenOnState = true;
  private ownedGiftIds: string[] = [];
  private lampPointLight?: THREE.PointLight;
  private lampShadeMaterials: Array<{
    mat: THREE.MeshStandardMaterial;
    baseEmissive: THREE.Color;
  }> = [];
  private closetPointLight?: THREE.PointLight;
  private curtainNodes: {
    left?: THREE.Object3D;
    right?: THREE.Object3D;
    openScaleZ: number;
    closedScaleZ: number;
  } = { openScaleZ: 0.42, closedScaleZ: 1.0 };
  private pcScreenMaterials: THREE.MeshStandardMaterial[] = [];
  private windowSkyMeshes: Array<{
    geometry: THREE.BufferGeometry;
    baseUvs: Float32Array;
  }> = [];
  private giftsGroup?: THREE.Group;
  private hiddenClosetParts: {
    shelfFront?: { node: THREE.Object3D; closed: THREE.Vector3; openOffset: THREE.Vector3 };
    shelfSlide?: { node: THREE.Object3D; closed: THREE.Vector3; openOffset: THREE.Vector3 };
    fusumaDoor?: { node: THREE.Object3D; closed: THREE.Vector3; openOffset: THREE.Vector3 };
  } = {};
  private hiddenClosetProgress = 0;
  private hiddenClosetTarget = 0;

  public renderer?: THREE.WebGLRenderer;
  private clock: THREE.Clock;
  private elapsedMsMid: number = 0;
  private elapsedMsSlow: number = 0;
  private scene?: THREE.Scene;
  private camera?: THREE.PerspectiveCamera;
  private cameraControls?: OrbitControls;
  private stats?: Stats;
  private statsMesh?: THREE.Mesh;
  private gui?: GUI;
  private guiMesh?: THREE.Mesh;

  private sendScreenshotToCallback: boolean;
  private screenshotCallback: BlobCallback | undefined;

  private mediaRecorder?: MediaRecorder;
  private recordedChunks: Blob[] = [];
  private videoStream: any;

  // XR
  public currentSession: XRSession | null = null;
  private hand1: THREE.Group | null = null;
  private hand2: THREE.Group | null = null;
  private controller1: THREE.Group | null = null;
  private controller2: THREE.Group | null = null;
  private usingController1 = false;
  private usingController2 = false;
  private controllerGrip1: THREE.Group | null = null;
  private controllerGrip2: THREE.Group | null = null;
  private isPinching1 = false;
  private isPinching2 = false;
  private igroup: InteractiveGroup | null = null;

  private gparams = {
    "y-offset": 0,
    "room-x": 0,
    "room-y": 0,
    "room-z": 0,
    "room-scale": 1,
  };
  private updateMsPanel: any = null;
  private renderMsPanel: any = null;
  private scenarioMsPanel: any = null;
  private physicsMsPanel: any = null;
  private modelMsPanel: any = null;
  private bvhMsPanel: any = null;
  private raycastMsPanel: any = null;
  private statsMsPanel: any = null;

  private bvhWorker: WorkerBase | null = null;
  private modelBVHGenerator: StaticGeometryGenerator | null = null;
  private modelGeometry: THREE.BufferGeometry | null = null;
  private modelMeshHelper: THREE.Mesh | null = null;
  private modelBVHHelper: MeshBVHHelper | null = null;
  private roomBVHHelperGroup = new THREE.Group();
  private modelTargets: THREE.Mesh[] = [];
  private roomTargets: THREE.Mesh[] = [];
  private raycaster = new THREE.Raycaster();
  private raycasterTempM = new THREE.Matrix4();
  private intersectsModel: THREE.Intersection[] = [];
  private intersectsRoom: THREE.Intersection[] = [];

  private jointMeshes1: THREE.Mesh[] = []; // controller1
  private jointMeshes2: THREE.Mesh[] = []; // controller2
  private handGroup = new THREE.Group();

  private closestPart1: THREE.Object3D | null = null;
  private closestPart2: THREE.Object3D | null = null;

  private mouse = new THREE.Vector2();
  private sceneLights: {
    dir?: THREE.DirectionalLight;
    hemi?: THREE.HemisphereLight;
    ambient?: THREE.AmbientLight;
    rim?: THREE.PointLight;
  } = {};
  private clickHandler: ((hit: { type: "kirino"; part: "head" | "face" | "body" } | { type: "furniture"; item: string }) => void) | null = null;
  private pointerDownPos: { x: number; y: number } | null = null;

  // Temp Disable : WebXR
  // private particleRenderer = new BatchedParticleRenderer();
  // private particleCartoonStarField: THREE.Object3D | null = null;

  private ammo: any;
  private collisionConfiguration: any;
  private dispatcher: any
  private broadphase: any;
  private solver: any;
  private physicsWorld: any;
  private transformAux1: any;
  private tempBtVec3_1: any;

  private scenario: any;
  private scenarioLoading: boolean = false;

  constructor() {
    this.isReady = false;
    this.sendScreenshotToCallback = false;
    this.screenshotCallback = undefined;

    // animate
    this.clock = new THREE.Clock();
    this.clock.start();
  }

  public async setup(canvas: HTMLCanvasElement) {
    console.log("setup canvas");
    const parentElement = canvas.parentElement;
    const width = parentElement?.clientWidth || canvas.width;
    const height = parentElement?.clientHeight || canvas.height;

    let WebRendererType = THREE.WebGLRenderer;
    if (config("use_webgpu") === "true") {
      // @ts-ignore
      WebRendererType = (
        await import("three/src/renderers/webgpu/WebGPURenderer.js")
      ).default;
    }

    const renderer = new WebRendererType({
      canvas: canvas,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
    }) as THREE.WebGLRenderer;
    this.renderer = renderer;

    renderer.setClearColor(this.petMode ? 0x000000 : 0xf6ede4, this.petMode ? 0 : 1)
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;

    renderer.setSize(width, height);
    renderer.setPixelRatio(this.getTargetPixelRatio());
    renderer.xr.enabled = true;
    // TODO should this be enabled for only the quest3?
    renderer.xr.setFramebufferScaleFactor(2.0); // reduce pixelation with minimal performance hit on quest 3
    // webgpu does not support foveation yet
    if (config("use_webgpu") !== "true") {
      renderer.xr.setFoveation(0);
    }

    // Temp Disable : WebXR
    // initialize phyics
    // we have this weird construct because ammo is loaded globally
    // and things get funny with hot reloading
    // if (typeof window.Ammo === 'undefined') {
    //   console.error("Ammo not found");
    // } else if (typeof window.Ammo === 'function') {
    //   this.ammo = await window.Ammo();
    // } else {
    //   this.ammo = window.Ammo;
    // }
    // if (this.ammo) {
    //   this.collisionConfiguration = new this.ammo.btDefaultCollisionConfiguration();
    //   this.dispatcher = new this.ammo.btCollisionDispatcher(this.collisionConfiguration);
    //   this.broadphase = new this.ammo.btDbvtBroadphase();
    //   this.solver = new this.ammo.btSequentialImpulseConstraintSolver();
    //   this.physicsWorld = new this.ammo.btDiscreteDynamicsWorld(
    //     this.dispatcher,
    //     this.broadphase,
    //     this.solver,
    //     this.collisionConfiguration
    //   );
    //   this.physicsWorld.setGravity(new this.ammo.btVector3(0, -7.8, 0));
    //   this.transformAux1 = new this.ammo.btTransform();
    //   this.tempBtVec3_1 = new this.ammo.btVector3(0, 0, 0);
    // }

    const scene = new THREE.Scene();
    this.scene = scene;

    // Soft pastel daylight rig matching Abigail Bloom room + MToon Kirino (zero blowout)
    const directionalLight = new THREE.DirectionalLight(0xfffaf2, 1.35);
    directionalLight.position.set(-1.6, 4.5, 3.2);
    directionalLight.castShadow = true;
    directionalLight.shadow.mapSize.set(2048, 2048);
    directionalLight.shadow.normalBias = 0.03;
    directionalLight.shadow.camera.near = 0.5;
    directionalLight.shadow.camera.far = 16;
    directionalLight.shadow.camera.left = -4;
    directionalLight.shadow.camera.right = 4;
    directionalLight.shadow.camera.top = 4;
    directionalLight.shadow.camera.bottom = -4;
    scene.add(directionalLight);

    const hemiLight = new THREE.HemisphereLight(0xfff9f5, 0xf2dce6, 0.85);
    scene.add(hemiLight);

    const ambientLight = new THREE.AmbientLight(0xfff8f4, 0.45);
    scene.add(ambientLight);

    const rimLight = new THREE.PointLight(0xffd8e8, 0.35, 7);
    rimLight.position.set(1.8, 2.2, -1.2);
    scene.add(rimLight);

    this.sceneLights = {
      dir: directionalLight,
      hemi: hemiLight,
      ambient: ambientLight,
      rim: rimLight,
    };

    scene.add(this.roomBVHHelperGroup);

    // camera
    const camera = new THREE.PerspectiveCamera(40.0, width / height, 0.1, 50.0);
    this.camera = camera;

    camera.position.set(0.2, 1.42, 3.65);

    const cameraControls = new OrbitControls(camera, renderer.domElement);
    this.cameraControls = cameraControls;

    cameraControls.screenSpacePanning = true;
    cameraControls.enableDamping = true;
    cameraControls.dampingFactor = 0.08;
    cameraControls.minDistance = 1.0;
    cameraControls.maxDistance = 5.4;
    cameraControls.minPolarAngle = 0.35;
    cameraControls.maxPolarAngle = Math.PI / 2 - 0.04;
    cameraControls.minAzimuthAngle = -Math.PI / 2.6;
    cameraControls.maxAzimuthAngle = Math.PI / 2.6;
    cameraControls.target.set(0, 0.92, -0.15);
    cameraControls.update();

    const igroup = new InteractiveGroup();
    this.igroup = igroup;

    igroup.position.set(-0.25, 1.3, -0.8);
    igroup.rotation.set(0, Math.PI / 8, 0);
    igroup.visible = false;
    scene.add(igroup);

    igroup.listenToPointerEvents(renderer, camera);

    canvas.addEventListener("mousemove", (event) => {
      this.mouse.x = (event.clientX / window.innerWidth) * 2 - 1;
      this.mouse.y = -(event.clientY / window.innerHeight) * 2 + 1;
    });

    canvas.addEventListener("pointerdown", (event) => {
      this.pointerDownPos = { x: event.clientX, y: event.clientY };
    });

    canvas.addEventListener("pointerup", (event) => {
      if (!this.pointerDownPos || !this.clickHandler || !this.camera || !this.scene) return;
      const moved = Math.hypot(
        event.clientX - this.pointerDownPos.x,
        event.clientY - this.pointerDownPos.y
      );
      this.pointerDownPos = null;
      if (moved > 8) return; // orbit drag, not click

      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      const rc = new THREE.Raycaster();
      rc.setFromCamera(ndc, this.camera);

      // 1. Check Kirino first
      if (this.model?.vrm?.scene) {
        const kirinoHits = rc.intersectObject(this.model.vrm.scene, true);
        if (kirinoHits.length > 0) {
          const hitPt = kirinoHits[0].point;
          const headNode = this.model.vrm.humanoid.getNormalizedBoneNode("head");
          const headY = headNode
            ? headNode.getWorldPosition(new THREE.Vector3()).y
            : 1.32;
          let part: "head" | "face" | "body" = "body";
          if (hitPt.y >= headY + 0.08) {
            part = "head";
          } else if (hitPt.y >= headY - 0.14) {
            part = "face";
          }
          this.clickHandler({ type: "kirino", part });
          return;
        }
      }

      // 2. Check interactive room furniture (skipped when hidden in pet mode)
      if (!this.petMode && this.room?.room) {
        const roomHits = rc.intersectObject(this.room.room, true);
        for (const hit of roomHits) {
          let cur: THREE.Object3D | null = hit.object;
          while (cur) {
            const n = (cur.name || "").toLowerCase();
            if (n.includes("hiddencloset")) {
              this.clickHandler({ type: "furniture", item: "closet" });
              return;
            }
            if (n.includes("lamp_main")) {
              this.clickHandler({ type: "furniture", item: "lamp" });
              return;
            }
            if (n.includes("curtain_left") || n.includes("curtain_right")) {
              this.clickHandler({ type: "furniture", item: "curtain" });
              return;
            }
            if (n.includes("pc_screen") || n.includes("pc_setup") || n.includes("computer")) {
              this.clickHandler({ type: "furniture", item: "pc" });
              return;
            }
            if (n.includes("aquarium") || n === "fish") {
              this.clickHandler({ type: "furniture", item: "aquarium" });
              return;
            }
            if (n.includes("shelves") || n.includes("cd_rack") || n.includes("books_magazines")) {
              this.clickHandler({ type: "furniture", item: "shelves" });
              return;
            }
            if (n.includes("clock")) {
              this.clickHandler({ type: "furniture", item: "clock" });
              return;
            }
            if (
              n.includes("desk") ||
              n.includes("chair") ||
              n.includes("table") ||
              n.includes("vanity") ||
              n.includes("dresser") ||
              n.includes("wardrobe") ||
              n.includes("bed_main") ||
              n.includes("sofa_main") ||
              n.includes("stool") ||
              n.includes("mirror")
            ) {
              this.clickHandler({ type: "furniture", item: "desk" });
              return;
            }
            cur = cur.parent;
          }
        }
      }
    });

    // check if controller is available
    try {
      const controller1 = renderer.xr.getController(0);
      this.controller1 = controller1;

      const controller2 = renderer.xr.getController(1);
      this.controller2 = controller2;

      scene.add(controller1);
      scene.add(controller2);

      // @ts-ignore
      controller1.addEventListener("connected", (event) => {
        this.usingController1 = true;
      });
      // @ts-ignore
      controller2.addEventListener("connected", (event) => {
        this.usingController2 = true;
      });

      const controllerModelFactory = new XRControllerModelFactory();

      const controllerGrip1 = renderer.xr.getControllerGrip(0);
      this.controllerGrip1 = controllerGrip1;

      controllerGrip1.add(
        controllerModelFactory.createControllerModel(controllerGrip1),
      );
      scene.add(controllerGrip1);

      const controllerGrip2 = renderer.xr.getControllerGrip(1);
      this.controllerGrip2 = controllerGrip2;

      controllerGrip2.add(
        controllerModelFactory.createControllerModel(controllerGrip2),
      );
      scene.add(controllerGrip2);

      const handModelFactory = new XRHandModelFactory();

      const hand1 = renderer.xr.getHand(0);
      this.hand1 = hand1;
      this.hand1.add(handModelFactory.createHandModel(this.hand1,"mesh"))
      scene.add(hand1);

      const hand2 = renderer.xr.getHand(1);
      this.hand2 = hand2;
      this.hand2.add(handModelFactory.createHandModel(this.hand2,"mesh"))
      scene.add(hand2);

      // @ts-ignore
      hand1.addEventListener("pinchstart", () => {
        this.isPinching1 = true;
      });
      // @ts-ignore
      hand2.addEventListener("pinchstart", () => {
        this.isPinching2 = true;
      });

      // @ts-ignore
      hand1.addEventListener("pinchend", () => {
        this.isPinching1 = false;
      });
      // @ts-ignore
      hand2.addEventListener("pinchend", () => {
        this.isPinching2 = false;
      });

      {
        const geometry = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0, -1),
        ]);

        const line = new THREE.Line(geometry);
        line.scale.z = 5;

        controller1.add(line.clone());
        controller2.add(line.clone());
      }

      // webgpu does not support xr controller events yet
      if (config("use_webgpu") !== "true") {
        // @ts-ignore
        igroup.listenToXRControllerEvents(controller1);
        // @ts-ignore
        igroup.listenToXRControllerEvents(controller2);
      }
    } catch (e) {
      console.log("No controller available", e);
    }

    // gui
    const gui = new GUI();
    this.gui = gui;
    let updateDebounceId: ReturnType<typeof setTimeout> | null = null;
    gui.add(this.gparams, "room-x", -10, 10).onChange((value: number) => {
      this.room?.room?.position.setX(value);
    });
    gui.add(this.gparams, "room-y", -10, 10).onChange((value: number) => {
      this.room?.room?.position.setY(value);
    });
    gui.add(this.gparams, "room-z", -10, 10).onChange((value: number) => {
      this.room?.room?.position.setZ(value);
    });
    gui.add(this.gparams, "room-scale", 0, 1).onChange((value: number) => {
      this.room?.room?.scale.set(value, value, value);
    });

    gui.add(this.gparams, "y-offset", -0.2, 0.2).onChange((value: number) => {
      if (updateDebounceId) {
        clearTimeout(updateDebounceId);
      }

      updateDebounceId = setTimeout(() => {
        this.teleport(0, value, 0);
        this.gparams["y-offset"] = 0;
      }, 1000);
    });

    // Temp Disable : WebXR
    gui.domElement.style.visibility = 'hidden';

    const guiMesh = new HTMLMesh(gui.domElement);
    this.guiMesh = guiMesh;

    guiMesh.position.x = 0;
    guiMesh.position.y = 0;
    guiMesh.position.z = 0;
    guiMesh.scale.setScalar(2);
    igroup.add(guiMesh);

    // stats
    const stats = new Stats();
    this.stats = stats;

    stats.dom.style.width = "80px";
    stats.dom.style.height = "48px";
    stats.dom.style.position = "absolute";
    stats.dom.style.top = "0px";
    stats.dom.style.left = window.innerWidth - 80 + "px";
    document.body.appendChild(stats.dom);

    // Temp Disable : WebXR
    stats.dom.style.visibility = "hidden";

    this.updateMsPanel = stats.addPanel(
      new Stats.Panel("update_ms", "#fff", "#221"),
    );
    this.renderMsPanel = stats.addPanel(
      new Stats.Panel("render_ms", "#ff8", "#221"),
    );
    this.scenarioMsPanel = stats.addPanel(
      new Stats.Panel("scenario_ms", "#f8f", "#221"),
    );
    this.physicsMsPanel = stats.addPanel(
      new Stats.Panel("physics_ms", "#88f", "#212"),
    );
    this.modelMsPanel = stats.addPanel(
      new Stats.Panel("model_ms", "#f8f", "#212"),
    );
    this.bvhMsPanel = stats.addPanel(new Stats.Panel("bvh_ms", "#8ff", "#122"));
    this.raycastMsPanel = stats.addPanel(
      new Stats.Panel("raycast_ms", "#f8f", "#212"),
    );
    this.statsMsPanel = stats.addPanel(
      new Stats.Panel("stats_ms", "#8f8", "#212"),
    );

    // Temp Disable : WebXR
    const statsMesh = new HTMLMesh(stats.dom);
    this.statsMesh = statsMesh;

    statsMesh.position.x = 0;
    statsMesh.position.y = 0.25;
    statsMesh.position.z = 0;
    statsMesh.scale.setScalar(2.5);
    igroup.add(statsMesh);

    // this.bvhWorker = new GenerateMeshBVHWorker();
    this.raycaster.firstHitOnly = true;

    // Temp Disable : WebXR
    // add joint / hand meshes
    // {
    //   const geometry = new THREE.BoxGeometry(0.005, 0.005, 0.005);
    //   const material = new THREE.MeshStandardMaterial({
    //     color: 0xffffff,
    //     roughness: 1.0,
    //     metalness: 0.0,
    //   });

    //   const mesh = new THREE.Mesh(geometry, material);

    //   const lineGeometry = new THREE.BufferGeometry().setFromPoints([
    //     new THREE.Vector3(0, 0, 0),
    //     new THREE.Vector3(0, -1, 0),
    //   ]);

    //   const line = new THREE.Line(lineGeometry);
    //   line.scale.z = 5;

    //   for (const _ of joints) {
    //     // Make joint mesh invisible
    //     const clonedMesh = mesh.clone();
    //     clonedMesh.visible = false; 

    //     this.jointMeshes1.push(clonedMesh);
    //     this.jointMeshes2.push(clonedMesh);
    //     // this.jointMeshes1[this.jointMeshes1.length - 1].add(line.clone());
    //     // this.jointMeshes2[this.jointMeshes2.length - 1].add(line.clone());

    //     this.handGroup.add(this.jointMeshes1[this.jointMeshes1.length - 1]);
    //     this.handGroup.add(this.jointMeshes2[this.jointMeshes2.length - 1]);
    //   }

    //   this.handGroup.visible = false;
    //   scene.add(this.handGroup);
    // }

    // {
    //   const geometry = new THREE.SphereGeometry(1, 16, 16);
    //   const material = new THREE.MeshBasicMaterial({
    //     color: 0xffff00,
    //     transparent: true,
    //     opacity: 0.5,
    //   });
    //   const mesh = new THREE.Mesh(geometry, material);
    //   this.closestPart1 = mesh.clone();
    //   this.closestPart2 = mesh.clone();
    //   this.closestPart1.visible = false;
    //   this.closestPart2.visible = false;
    //   scene.add(this.closestPart1);
    //   scene.add(this.closestPart2);
    // }

    // this.particleRenderer = new BatchedParticleRenderer();
    // scene.add(this.particleRenderer);

    // Temp Disable : WebXR
    // new QuarksLoader().load('particles/cartoon_star_field', (obj) => {
    //   this.particleCartoonStarField = obj;

    //   this.newParticleInstance();
    // });

    window.addEventListener("resize", () => {
      this.resize();
    });

    this.isReady = true;
    renderer.setAnimationLoop(() => {
      this.update();
    });
  }

  // Temp Disable : WebXR
  // public newParticleInstance() {
  //   function listener(event: any) {
  //     console.log(event.type);
  //   }

  //   const effect = this.particleCartoonStarField!.clone(true);
  //   QuarksUtil.runOnAllParticleEmitters(effect, (emitter) => {
  //       emitter.system.addEventListener("emitEnd", listener);
  //   })
  //   QuarksUtil.setAutoDestroy(effect, true);
  //   QuarksUtil.addToBatchRenderer(effect, this.particleRenderer);
  //   QuarksUtil.play(effect);
  //   this.scene!.add(effect);
  // }

  public getCanvas() {
    return this.renderer?.domElement?.parentElement?.getElementsByTagName(
      "canvas",
    )[0];
  }

  public async onSessionStarted(
    session: XRSession,
    immersiveType: XRSessionMode,
  ) {
    if (!this.renderer) return;
    console.log("session", session);

    const canvas = this.getCanvas();
    // TODO this needs to be set to none to prevent double render breaking the compositing
    // except on desktop using emulator, then it should not be changed
    // canvas!.style.display = "none";

    this.renderer.xr.setReferenceSpaceType("local");
    await this.renderer.xr.setSession(session);

    this.teleport(0, -1.2, -1);

    // TODO igroup should only be visible if xr doesnt support dom-overlay
    this.igroup!.visible = true;
    if (immersiveType === "immersive-vr") {
      this.handGroup.visible = true;
    }

    this.currentSession = session;
    this.currentSession.addEventListener("end", () => this.onSessionEnded());

    /*
    // TODO this doesnt seem to do anything
    // https://developers.meta.com/horizon/documentation/web/webxr-frames/
    if (this.currentSession) {
      if (this.currentSession.frameRate !== undefined) {
        console.log("frame rate", this.currentSession.frameRate);

        if (this.currentSession.supportedFrameRates !== undefined) {
          const frameRates = this.currentSession.supportedFrameRates;
          console.log("supported frame rates", frameRates);

          this.currentSession.updateTargetFrameRate(frameRates[3]);
        }
      }
    }
    */
  }

  public onSessionEnded(/*event*/) {
    // TODO investigate this
    if (!this) {
      console.error("onSessionEnded called without this");
      return;
    }
    if (!this.currentSession) return;

    // reset camera
    this.camera!.position.set(0, -3, 3.5);
    this.resetCamera();

    const canvas = this.getCanvas();
    canvas!.style.display = "inline";

    this.currentSession.removeEventListener("end", this.onSessionEnded);
    this.currentSession = null;

    this.igroup!.visible = false;
    this.handGroup.visible = false;
  }

  public teleport(x: number, y: number, z: number) {
    if (!this.renderer?.xr?.isPresenting) return;

    const baseReferenceSpace = this.renderer!.xr.getReferenceSpace();
    if (!baseReferenceSpace) {
      console.warn("baseReferenceSpace not found");
      return;
    }

    const offsetPosition = { x, y, z, w: 1 };
    const offsetRotation = new THREE.Quaternion();
    // offsetRotation.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    const transform = new XRRigidTransform(offsetPosition, offsetRotation);
    const teleportSpaceOffset =
      baseReferenceSpace.getOffsetReferenceSpace(transform);

    this.renderer!.xr.setReferenceSpace(teleportSpaceOffset);
  }

  public cancelPendingVrm() {
    this.modelRequest++;
    this.motionRequest++;
    this.loadingModel = undefined;
  }

  public async loadVrm(
    url: string,
    setLoadingProgress: (progress: string) => void,
  ) {
    // The canvas and auth bootstrap may request the same outfit concurrently.
    if (this.loadingModel?.url === url) return this.loadingModel.ready;
    const ready = this.loadModel(url, setLoadingProgress);
    this.loadingModel = { url, ready };
    try {
      return await ready;
    } finally {
      if (this.loadingModel?.ready === ready) this.loadingModel = undefined;
    }
  }

  private async loadModel(url: string, setLoadingProgress: (progress: string) => void) {
    const request = ++this.modelRequest;
    const fetchUrl =
      url.includes("/vrm/kirino_") && !url.includes("?v=")
        ? `${url}?v=fullexpr2`
        : url;
    // Keep the old outfit visible until its replacement has sampled the
    // first idle frame. A slower previous request may no longer own the scene.
    const next = new Model(this.camera || new THREE.Object3D());
    try {
      const animationUrl =
        config("animation_procedural") !== "true" ? config("animation_url") : "";
      const shouldPreloadVrma = Boolean(animationUrl && animationUrl.includes("vrma"));
      let animation: any = null;
      if (shouldPreloadVrma) {
        [, animation] = await Promise.all([
          next.loadVRM(fetchUrl, setLoadingProgress),
          loadVRMAnimation(animationUrl),
        ]);
      } else {
        await next.loadVRM(fetchUrl, setLoadingProgress);
      }
      if (request !== this.modelRequest || !next.vrm) {
        next.unLoadVrm();
        return false;
      }
      if (animationUrl) {
        if (!shouldPreloadVrma) {
          animation = await loadMixamoAnimation(animationUrl, next.vrm);
        }
        if (animation) await next.loadAnimation(animation, animationUrl.split("/").pop());
      }
      if (request !== this.modelRequest) {
        next.unLoadVrm();
        return false;
      }
      next.update(0);
    } catch (error) {
      next.unLoadVrm();
      throw error;
    }
    const keepView = !!this.model?.vrm && !!this.room?.room;
    this.unloadVRM();
    this.model = next;
    this.modelUrl = url.split("?")[0];

    // Temp Disable : WebXR
    // build bvh
    // this.modelBVHGenerator = new StaticGeometryGenerator(this.model.vrm.scene);
    // setLoadingProgress("Creating geometry");

    // TODO show during debug mode
    const wireframeMaterial = new THREE.MeshBasicMaterial({
      wireframe: true,
      transparent: true,
      opacity: 0.05,
      depthWrite: false,
    });
    this.modelMeshHelper = new THREE.Mesh(
      new THREE.BufferGeometry(),
      wireframeMaterial,
    );
    this.modelTargets = [this.modelMeshHelper];

    if (config("debug_gfx") === "true") {
      this.scene!.add(this.modelMeshHelper);
    }

    this.modelBVHHelper = new MeshBVHHelper(this.modelMeshHelper);
    if (config("debug_gfx") === "true") {
      this.scene!.add(this.modelBVHHelper);
    }

    this.scene!.add(next.vrm.scene);
    if (!keepView) this.resetCamera();
    return true;
  }

  public unloadVRM(): void {
    this.cancelPendingVrm();
    this.modelUrl = "";
    if (this.model?.vrm) {
      this.scene!.remove(this.model.vrm.scene);
      // TODO if we don't dispose and create a new geometry then it seems like the performance gets slower
      {
        const geometry = this.modelMeshHelper?.geometry;
        geometry?.dispose();
        for (const key in geometry?.attributes) {
          geometry?.deleteAttribute(key);
        }
        this.scene!.remove(this.modelMeshHelper as THREE.Object3D);
        this.scene!.remove(this.modelBVHHelper as THREE.Object3D);
      }
      this.model?.unLoadVrm();
    }
  }

  public async loadRoom(
    url: string,
    pos: THREE.Vector3,
    rot: THREE.Euler,
    scale: THREE.Vector3,
    setLoadingProgress: (progress: string) => void,
  ) {
    if (this.room?.room) {
      this.unloadRoom();
    }

    this.room = new Room();
    setLoadingProgress("Loading room");
    await this.room.loadRoom(url, setLoadingProgress);
    setLoadingProgress(`Room load complete ${this.room}`);
    if (!this.room?.room) return;

    this.gparams["room-x"] = pos.x;
    this.gparams["room-y"] = pos.y;
    this.gparams["room-z"] = pos.z;
    this.gparams["room-scale"] = scale.x; // TODO should be uniform scale ?
    this.gui!.controllers.forEach((c) => {
      c.updateDisplay();
    });

    this.room.room.position.set(pos.x, pos.y, pos.z);
    this.room.room.rotation.set(rot.x, rot.y, rot.z);
    this.room.room.scale.set(scale.x, scale.y, scale.z);
    this.scene!.add(this.room.room);

    // build bvh
    this.roomTargets = [];
    for (let child of this.room.room.children) {
      if (child instanceof THREE.Mesh) {
        // this must be cloned because the worker breaks rendering for some reason
        this.roomTargets.push(child);
        const geometry = child.geometry.clone() as THREE.BufferGeometry;
        const bvh = await this.bvhWorker!.generate(geometry, {
          maxLeafTris: 1,
        })!;
        child.geometry.boundsTree = bvh;

        if (config("debug_gfx") === "true") {
          const helper = new MeshBVHHelper(child, bvh);
          helper.color.set(0xe91e63);
          this.roomBVHHelperGroup.add(helper);
        }
      }
    }

    this.scene!.add(this.roomBVHHelperGroup);
  }

  /**
   * Load an imported 3D pastel diorama bedroom GLB (Abigail Bloom / bokoko33 MIT)
   * with auto-scaling to human metric scale (wall height ~2.65m), floor snapping,
   * aquarium glass shader, Kirino PC screen texture, and animated swimming fish.
   */
  public hasRoom(): boolean {
    return Boolean(this.room?.room);
  }

  public async loadCozyRoom(
    url: string,
    setLoadingProgress?: (progress: string) => void,
  ): Promise<void> {
    if (this.loadingRoom?.url === url) return this.loadingRoom.ready;
    const ready = this.loadCozyRoomInner(url, setLoadingProgress);
    this.loadingRoom = { url, ready };
    try {
      return await ready;
    } finally {
      if (this.loadingRoom?.ready === ready) this.loadingRoom = undefined;
    }
  }

  private async loadCozyRoomInner(
    url: string,
    setLoadingProgress?: (progress: string) => void,
  ): Promise<void> {
    if (this.room?.room) {
      this.unloadRoom();
    }

    this.room = new Room();
    const isLikelyV2 = url.includes("kirino_room_v2");
    const [, fetchedAnchors] = await Promise.all([
      this.room.loadRoom(url, setLoadingProgress ?? (() => {})),
      isLikelyV2 ? loadRoomAnchorsV2() : Promise.resolve(null),
    ]);
    if (!this.room?.room || !this.scene) return;

    const roomRoot = this.room.room;
    const isKirinoRoomV2 = Boolean(
      roomRoot.getObjectByName("PC_Screen") &&
        roomRoot.getObjectByName("Window_Sky") &&
        roomRoot.getObjectByName("Curtain_Left"),
    );
    const isKirinoRoomV1 = Boolean(
      roomRoot.getObjectByName("HiddenCloset_ShelfFront") ||
        roomRoot.getObjectByName("Rug_GreenOval"),
    );

    if (isKirinoRoomV2) {
      this.roomVersion = "v2";
      const anchors = fetchedAnchors ?? (await loadRoomAnchorsV2());
      this.roomAnchors = anchors;
      this.hiddenClosetParts = {};
      this.lampShadeMaterials = [];
      this.pcScreenMaterials = [];
      this.windowSkyMeshes = [];

      const nonCastingNodes = new Set([
        "Room_Shell",
        "Rug_PinkBase",
        "Rug_GreenOval",
        "Door_West",
        "Window_Sky",
        "Wall_Decor",
        "Garland_Pink",
        "Curtain_Left",
        "Curtain_Right",
      ]);
      const mirrorMat = new THREE.MeshStandardMaterial({
        color: 0xe6f0fa,
        roughness: 0.16,
        metalness: 0.22,
        emissive: 0x2c3442,
        emissiveIntensity: 0.45,
      });

      const seenLampMats = new Set<THREE.Material>();
      const seenPcMats = new Set<THREE.Material>();

      roomRoot.traverse((obj: any) => {
        if (!obj.isMesh) return;
        const nodeName = obj.name || "";
        const parentName = obj.parent?.name || "";
        const isWindowSky = nodeName === "Window_Sky" || parentName === "Window_Sky";
        const isLampNode = nodeName === "Lamp_Main" || parentName === "Lamp_Main";
        const isPcScreen = nodeName === "PC_Screen" || parentName === "PC_Screen";

        if (isWindowSky && obj.geometry?.getAttribute) {
          const uvAttr = obj.geometry.getAttribute("uv");
          if (uvAttr) {
            this.windowSkyMeshes.push({
              geometry: obj.geometry,
              baseUvs: new Float32Array(uvAttr.array),
            });
          }
        }

        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        let isGlass = false;
        const nextMats = mats.map((m: any) => {
          if (!m) return m;
          if (m.name === "Mat_WindowGlass") {
            isGlass = true;
            return m;
          }
          if (m.name === "Mat_Mirror") {
            return mirrorMat;
          }
          if ((m.name === "Mat_LampShade" || isLampNode && m.name?.includes("LampShade")) && !seenLampMats.has(m)) {
            seenLampMats.add(m);
            this.lampShadeMaterials.push({
              mat: m as THREE.MeshStandardMaterial,
              baseEmissive: m.emissive ? m.emissive.clone() : new THREE.Color(0xffd2a0),
            });
          }
          if ((m.name === "Mat_PCScreen" || isPcScreen) && !seenPcMats.has(m)) {
            seenPcMats.add(m);
            this.pcScreenMaterials.push(m as THREE.MeshStandardMaterial);
          }
          return m;
        });
        if (Array.isArray(obj.material)) {
          obj.material = nextMats;
        } else if (nextMats[0]) {
          obj.material = nextMats[0];
        }

        const isNonCasting = nonCastingNodes.has(nodeName) || nonCastingNodes.has(parentName);
        obj.castShadow = !isNonCasting && !isGlass;
        obj.receiveShadow = !isGlass && !isWindowSky;
      });

      // Room v2 Rug_GreenOval center is baked directly at world origin (0, 0, 0).
      const offset = anchors.room.room_offset_required || [0, 0, 0];
      roomRoot.position.set(offset[0], offset[1], offset[2]);

      const bindClosetPart = (
        name: keyof RoomAnchorsV2["hidden_closet"]["parts"],
        fallbackOffset: [number, number, number],
      ) => {
        const node = roomRoot.getObjectByName(name);
        if (!node) return undefined;
        const spec = anchors.hidden_closet.parts[name];
        const off = spec?.open_offset || fallbackOffset;
        return {
          node,
          closed: node.position.clone(),
          openOffset: new THREE.Vector3(off[0], off[1], off[2]),
        };
      };
      this.hiddenClosetParts = {
        shelfFront: bindClosetPart("HiddenCloset_ShelfFront", [0, 0, 0.55]),
        shelfSlide: bindClosetPart("HiddenCloset_ShelfSlide", [-0.74, 0, 0]),
        fusumaDoor: bindClosetPart("HiddenCloset_FusumaDoor", [1.6, 0, 0]),
      };

      const curtainSpec = anchors.interactive_nodes.curtains;
      this.curtainNodes = {
        left: roomRoot.getObjectByName(curtainSpec.left_node) || undefined,
        right: roomRoot.getObjectByName(curtainSpec.right_node) || undefined,
        openScaleZ: curtainSpec.open_scale_z ?? 0.42,
        closedScaleZ: curtainSpec.closed_scale_z ?? 1.0,
      };
      this.curtainTarget = this.curtainOpenState ? 1 : 0;
      this.curtainProgress = this.curtainTarget;
      this.applyCurtainPose(this.curtainProgress);

      const roomContainer = new THREE.Group();
      roomContainer.name = "kirino-room-container";
      roomContainer.add(roomRoot);

      const lampSpec = anchors.interactive_nodes.lamp;
      const lampLight = new THREE.PointLight(
        new THREE.Color(lampSpec.color_hex || "#FFD2A0"),
        lampSpec.on_intensity ?? 2.4,
        lampSpec.distance ?? 5.8,
        lampSpec.decay ?? 2,
      );
      lampLight.name = "kirino-lamp-point-light";
      lampLight.castShadow = false;
      lampLight.position.set(
        lampSpec.point_light_pos[0],
        lampSpec.point_light_pos[1],
        lampSpec.point_light_pos[2],
      );
      roomContainer.add(lampLight);
      this.lampPointLight = lampLight;

      const closetLightSpec = anchors.interactive_nodes.hidden_closet_light;
      const closetLight = new THREE.PointLight(
        new THREE.Color(closetLightSpec.color_hex || "#FFD9A6"),
        0,
        closetLightSpec.distance ?? 2.8,
        2,
      );
      closetLight.name = "kirino-closet-point-light";
      closetLight.castShadow = false;
      closetLight.position.set(
        closetLightSpec.point_light_pos[0],
        closetLightSpec.point_light_pos[1],
        closetLightSpec.point_light_pos[2],
      );
      roomContainer.add(closetLight);
      this.closetPointLight = closetLight;

      const giftsGroup = new THREE.Group();
      giftsGroup.name = "kirino-gifts-group";
      roomContainer.add(giftsGroup);
      this.giftsGroup = giftsGroup;

      if (typeof document !== "undefined") {
        const sc = document.createElement("canvas");
        sc.width = 128;
        sc.height = 128;
        const sctx = sc.getContext("2d");
        if (sctx) {
          const grad = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
          grad.addColorStop(0, "rgba(62, 42, 54, 0.30)");
          grad.addColorStop(0.55, "rgba(62, 42, 54, 0.12)");
          grad.addColorStop(1, "rgba(62, 42, 54, 0)");
          sctx.fillStyle = grad;
          sctx.fillRect(0, 0, 128, 128);
          const shadowTex = new THREE.CanvasTexture(sc);
          const shadowMesh = new THREE.Mesh(
            new THREE.PlaneGeometry(0.68, 0.68),
            new THREE.MeshBasicMaterial({
              map: shadowTex,
              transparent: true,
              depthWrite: false,
            }),
          );
          shadowMesh.name = "kirino-contact-shadow";
          shadowMesh.rotation.x = -Math.PI / 2;
          shadowMesh.position.set(0, 0.013, 0);
          roomContainer.add(shadowMesh);
        }
      }

      this.hiddenClosetProgress = this.hiddenClosetTarget;
      this.applyHiddenClosetPose(this.hiddenClosetProgress);
      this.applyLampState();
      this.applyPcScreenState();
      this.applyRoomGifts();

      this.room.room = roomContainer;
      this.scene.add(roomContainer);
      if (this.petMode) {
        roomContainer.visible = false;
        this.scene.background = null;
        this.renderer?.setClearColor(0x000000, 0);
        this.applyPetCamera();
      } else {
        this.setTimeAtmosphere(this.roomTimeMode);
        this.setCameraPreset("room");
      }
      return;
    }

    if (isKirinoRoomV1) {
      this.roomVersion = "v1";
      this.hiddenClosetParts = {};

      const nonCastingNodes = new Set([
        "Room_Shell",
        "Rug_PinkBase",
        "Rug_GreenOval",
        "Door_West",
      ]);
      const mirrorMat = new THREE.MeshStandardMaterial({
        color: 0xe6f0fa,
        roughness: 0.16,
        metalness: 0.22,
        emissive: 0x2c3442,
        emissiveIntensity: 0.45,
      });

      roomRoot.traverse((obj: any) => {
        if (!obj.isMesh) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        let isGlass = false;
        const nextMats = mats.map((m: any) => {
          if (!m) return m;
          if (m.name === "Mat_WindowGlass") {
            isGlass = true;
            return m;
          }
          if (m.name === "Mat_Mirror") {
            return mirrorMat;
          }
          return m;
        });
        if (Array.isArray(obj.material)) {
          obj.material = nextMats;
        } else if (nextMats[0]) {
          obj.material = nextMats[0];
        }
        const isNonCasting =
          nonCastingNodes.has(obj.name) || nonCastingNodes.has(obj.parent?.name || "");
        obj.castShadow = !isNonCasting && !isGlass;
        obj.receiveShadow = !isGlass;
      });

      // Align Rug_GreenOval center [0.04, 0.004, -0.18] directly under Kirino at world (0, 0, 0).
      roomRoot.position.set(-0.04, 0, 0.18);

      const bindClosetPart = (
        name: string,
        openOffset: [number, number, number],
      ) => {
        const node = roomRoot.getObjectByName(name);
        if (!node) return undefined;
        return {
          node,
          closed: node.position.clone(),
          openOffset: new THREE.Vector3(openOffset[0], openOffset[1], openOffset[2]),
        };
      };
      this.hiddenClosetParts = {
        shelfFront: bindClosetPart("HiddenCloset_ShelfFront", [0, 0, 0.55]),
        shelfSlide: bindClosetPart("HiddenCloset_ShelfSlide", [-0.74, 0, 0]),
        fusumaDoor: bindClosetPart("HiddenCloset_FusumaDoor", [1.6, 0, 0]),
      };
      this.hiddenClosetProgress = this.hiddenClosetTarget;
      this.applyHiddenClosetPose(this.hiddenClosetProgress);

      const roomContainer = new THREE.Group();
      roomContainer.name = "kirino-room-container";
      roomContainer.add(roomRoot);

      if (typeof document !== "undefined") {
        const sc = document.createElement("canvas");
        sc.width = 128;
        sc.height = 128;
        const sctx = sc.getContext("2d");
        if (sctx) {
          const grad = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
          grad.addColorStop(0, "rgba(62, 42, 54, 0.30)");
          grad.addColorStop(0.55, "rgba(62, 42, 54, 0.12)");
          grad.addColorStop(1, "rgba(62, 42, 54, 0)");
          sctx.fillStyle = grad;
          sctx.fillRect(0, 0, 128, 128);
          const shadowTex = new THREE.CanvasTexture(sc);
          const shadowMesh = new THREE.Mesh(
            new THREE.PlaneGeometry(0.68, 0.68),
            new THREE.MeshBasicMaterial({
              map: shadowTex,
              transparent: true,
              depthWrite: false,
            }),
          );
          shadowMesh.name = "kirino-contact-shadow";
          shadowMesh.rotation.x = -Math.PI / 2;
          // Sit cleanly above Rug_GreenOval top surface (y = 0.010).
          shadowMesh.position.set(0, 0.013, 0);
          roomContainer.add(shadowMesh);
        }
      }

      this.room.room = roomContainer;
      this.scene.background = new THREE.Color(0xf6ede4);
      this.scene.add(roomContainer);
      this.setCameraPreset("room");
      return;
    }

    this.roomVersion = "legacy";

    // Hide portfolio-intro exterior props so only the cozy indoor diorama room shows
    const hiddenNames = new Set([
      "Cube",
      "Mini_Floor",
      "Mini Floor",
      "Mailbox",
      "Dirt",
      "FloorFirst",
      "FloorSecond",
      "FloorThird",
      "Flower1",
      "Flower2",
      "Lamp",
    ]);

    // Build a cute pastel Kirino / Meruru PC screen canvas texture
    let screenTex: THREE.CanvasTexture | null = null;
    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 512;
      c.height = 320;
      const ctx = c.getContext("2d");
      if (ctx) {
        // Computer screen UV in boko-room.glb is horizontally flipped; mirror canvas X so text reads cleanly
        ctx.save();
        ctx.translate(512, 0);
        ctx.scale(-1, 1);
        const g = ctx.createLinearGradient(0, 0, 512, 320);
        g.addColorStop(0, "#ff9ac6");
        g.addColorStop(0.5, "#ffd2e8");
        g.addColorStop(1, "#a7dcff");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 512, 320);
        ctx.fillStyle = "rgba(255,255,255,0.88)";
        ctx.fillRect(42, 46, 428, 220);
        ctx.fillStyle = "#ff5c9e";
        ctx.font = "bold 34px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("★ 星尘☆小魔女梅露露 ★", 256, 138);
        ctx.fillStyle = "#6c5ce7";
        ctx.font = "bold 24px sans-serif";
        ctx.fillText("Kirino's Room OS", 256, 195);
        ctx.restore();
        screenTex = new THREE.CanvasTexture(c);
        screenTex.colorSpace = THREE.SRGBColorSpace;
      }
    }

    roomRoot.children.forEach((child: any) => {
      if (hiddenNames.has(child.name)) {
        child.visible = false;
        return;
      }
      child.traverse((sub: any) => {
        if (sub.isMesh) {
          sub.castShadow = true;
          sub.receiveShadow = true;
        }
      });

      if (child.name === "Aquarium" && child.children?.[0]) {
        const glassMesh = child.children[0];
        glassMesh.material = new THREE.MeshPhysicalMaterial({
          color: 0x6ec3f5,
          roughness: 0.08,
          metalness: 0.0,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        });
        glassMesh.castShadow = false;
      }

      if (child.name === "Computer" && screenTex && child.children?.[1]) {
        child.children[1].material = new THREE.MeshBasicMaterial({
          map: screenTex,
        });
      }
    });

    // Scale room strictly by INTERIOR wall height (excluding underside diorama slab)
    // Raw interior floor sits at y ~ -0.26 (Desks/Aquarium base), wall top at y ~ 12.22 -> raw interior height ~ 12.48
    roomRoot.updateMatrixWorld(true);
    const bodyObj = roomRoot.getObjectByName("Body");
    const desksObj = roomRoot.getObjectByName("Desks");
    const bodyBox = bodyObj ? new THREE.Box3().setFromObject(bodyObj) : new THREE.Box3().setFromObject(roomRoot);
    const desksBox = desksObj ? new THREE.Box3().setFromObject(desksObj) : null;
    const rawFloorY = desksBox ? desksBox.min.y : -0.26;
    const rawWallTopY = bodyBox.max.y;
    const rawInteriorHeight = Math.max(1.0, rawWallTopY - rawFloorY);

    // Human-scale cozy bedroom: ~2.48m interior wall height so 1.56m Kirino stands comfortably inside with full backdrop
    const targetInteriorHeight = 2.48;
    const scale = targetInteriorHeight / rawInteriorHeight;

    const visibleBox = new THREE.Box3();
    roomRoot.children.forEach((child) => {
      if (child.visible) visibleBox.expandByObject(child);
    });
    const center = visibleBox.getCenter(new THREE.Vector3());

    // Position room in a wrapper rotated nicely to face the front-isometric camera
    const wrapper = new THREE.Group();
    wrapper.name = "kirino-pastel-room";
    roomRoot.scale.setScalar(scale);

    // Place interior floor surface strictly at y = 0
    roomRoot.position.set(-center.x * scale, -rawFloorY * scale, -center.z * scale);
    wrapper.add(roomRoot);

    // Fine-tune with Desks base in world space so Kirino's boots sit flush on the exact floor surface y = 0
    wrapper.updateMatrixWorld(true);
    if (desksObj) {
      const worldDeskBox = new THREE.Box3().setFromObject(desksObj);
      if (Number.isFinite(worldDeskBox.min.y)) {
        roomRoot.position.y -= worldDeskBox.min.y;
      }
    }

    // Rotate room so both pastel corner walls fill both desktop & mobile viewports cleanly behind Kirino
    wrapper.rotation.set(0, -0.58, 0);
    wrapper.position.set(-0.12, 0, -0.35);

    // Top-level room container so contact shadow stays locked at Kirino's feet world origin (0, 0.004, 0)
    const roomContainer = new THREE.Group();
    roomContainer.name = "kirino-room-container";
    roomContainer.add(wrapper);

    if (typeof document !== "undefined") {
      const sc = document.createElement("canvas");
      sc.width = 128;
      sc.height = 128;
      const sctx = sc.getContext("2d");
      if (sctx) {
        const grad = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
        grad.addColorStop(0, "rgba(62, 42, 54, 0.34)");
        grad.addColorStop(0.55, "rgba(62, 42, 54, 0.14)");
        grad.addColorStop(1, "rgba(62, 42, 54, 0)");
        sctx.fillStyle = grad;
        sctx.fillRect(0, 0, 128, 128);
        const shadowTex = new THREE.CanvasTexture(sc);
        const shadowMesh = new THREE.Mesh(
          new THREE.PlaneGeometry(0.68, 0.68),
          new THREE.MeshBasicMaterial({
            map: shadowTex,
            transparent: true,
            depthWrite: false,
          })
        );
        shadowMesh.name = "kirino-contact-shadow";
        shadowMesh.rotation.x = -Math.PI / 2;
        shadowMesh.position.set(0, 0.004, 0);
        roomContainer.add(shadowMesh);
      }
    }

    this.room.room = roomContainer;

    // Play animated swimming fish inside the aquarium if present
    if (this.room.animations && this.room.animations.length > 0) {
      this.room.mixer = new THREE.AnimationMixer(roomRoot);
      const swimAction = this.room.mixer.clipAction(this.room.animations[0]);
      swimAction.play();
    }

    this.scene.background = new THREE.Color(0xf6ede4);
    this.scene.add(roomContainer);
    this.setCameraPreset("room");
  }

  public setHiddenClosetOpen(open: boolean, instant = false): void {
    this.hiddenClosetTarget = open ? 1 : 0;
    if (instant) {
      this.hiddenClosetProgress = this.hiddenClosetTarget;
      this.applyHiddenClosetPose(this.hiddenClosetProgress);
    }
  }

  private applyHiddenClosetPose(progress: number): void {
    const smooth = (t: number) => {
      const c = THREE.MathUtils.clamp(t, 0, 1);
      return c * c * (3 - 2 * c);
    };
    const { shelfFront, shelfSlide, fusumaDoor } = this.hiddenClosetParts;
    // Sequential collision-free motion (5cm clearance between ShelfFront and ShelfSlide when fully pulled).
    if (shelfFront) {
      const t = smooth(progress / 0.4);
      shelfFront.node.position.copy(shelfFront.closed).addScaledVector(shelfFront.openOffset, t);
    }
    if (shelfSlide) {
      const t = smooth((progress - 0.4) / 0.32);
      shelfSlide.node.position.copy(shelfSlide.closed).addScaledVector(shelfSlide.openOffset, t);
    }
    if (fusumaDoor) {
      const t = smooth((progress - 0.68) / 0.32);
      fusumaDoor.node.position.copy(fusumaDoor.closed).addScaledVector(fusumaDoor.openOffset, t);
    }
    if (this.closetPointLight) {
      const maxIntensity =
        this.roomAnchors?.interactive_nodes.hidden_closet_light.on_intensity ?? 1.6;
      this.closetPointLight.intensity = maxIntensity * smooth((progress - 0.2) / 0.6);
    }
  }

  public setLampOn(on: boolean): void {
    this.lampOnState = Boolean(on);
    this.applyLampState();
  }

  private applyLampState(): void {
    const spec =
      this.roomAnchors?.interactive_nodes.lamp ||
      DEFAULT_ROOM_ANCHORS_V2.interactive_nodes.lamp;
    if (this.lampPointLight) {
      this.lampPointLight.intensity = this.lampOnState ? spec.on_intensity : 0;
    }
    for (const item of this.lampShadeMaterials) {
      if (this.lampOnState) {
        item.mat.emissive.copy(item.baseEmissive);
        item.mat.emissiveIntensity = spec.on_emissive_intensity;
      } else {
        item.mat.emissiveIntensity = 0;
      }
    }
  }

  public setCurtainOpen(open: boolean, instant = false): void {
    this.curtainOpenState = Boolean(open);
    this.curtainTarget = this.curtainOpenState ? 1 : 0;
    if (instant) {
      this.curtainProgress = this.curtainTarget;
      this.applyCurtainPose(this.curtainProgress);
    }
  }

  private applyCurtainPose(progress: number): void {
    const c = THREE.MathUtils.clamp(progress, 0, 1);
    const eased = c * c * (3 - 2 * c);
    const scaleZ = THREE.MathUtils.lerp(
      this.curtainNodes.closedScaleZ,
      this.curtainNodes.openScaleZ,
      eased,
    );
    if (this.curtainNodes.left) this.curtainNodes.left.scale.z = scaleZ;
    if (this.curtainNodes.right) this.curtainNodes.right.scale.z = scaleZ;
  }

  public setPcScreenOn(on: boolean): void {
    this.pcScreenOnState = Boolean(on);
    this.applyPcScreenState();
  }

  private applyPcScreenState(): void {
    const spec =
      this.roomAnchors?.interactive_nodes.pc_screen ||
      DEFAULT_ROOM_ANCHORS_V2.interactive_nodes.pc_screen;
    const onIntensity = THREE.MathUtils.clamp(spec.on_emissive_intensity ?? 0.5, 0.4, 0.55);
    for (const mat of this.pcScreenMaterials) {
      if (this.pcScreenOnState) {
        mat.color.setHex(0xffffff);
        mat.emissive.setRGB(1, 1, 1);
        mat.emissiveIntensity = onIntensity;
      } else {
        mat.color.set(spec.off_color_hex || "#1B1E28");
        mat.emissiveIntensity = spec.off_emissive_intensity ?? 0.0;
      }
    }
  }

  private applyWindowSky(sky: WindowSkyMood): void {
    this.currentWindowSky = sky;
    if (!this.windowSkyMeshes.length) return;
    const skySpec =
      this.roomAnchors?.interactive_nodes.window_sky ||
      DEFAULT_ROOM_ANCHORS_V2.interactive_nodes.window_sky;
    for (const entry of this.windowSkyMeshes) {
      const uvAttr = entry.geometry.getAttribute("uv") as THREE.BufferAttribute | undefined;
      if (!uvAttr) continue;
      const next = computeWindowSkyUvs(
        entry.baseUvs,
        sky,
        skySpec.default_state || "day",
        skySpec.three_flipY_false_offsets,
      );
      uvAttr.array.set(next);
      uvAttr.needsUpdate = true;
    }
  }

  public setRoomGifts(gifts: string[]): void {
    this.ownedGiftIds = Array.isArray(gifts) ? gifts.slice() : [];
    this.applyRoomGifts();
  }

  private applyRoomGifts(): void {
    if (!this.giftsGroup) return;
    while (this.giftsGroup.children.length > 0) {
      const child = this.giftsGroup.children[0];
      child.traverse((obj: any) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m: any) => m?.dispose?.());
        }
      });
      this.giftsGroup.remove(child);
    }
    const matched = resolveGiftSlotAnchors(this.roomAnchors, this.ownedGiftIds);
    for (const { giftId, anchor } of matched) {
      const prop = this.buildGiftPlaceholder(giftId);
      if (!prop) continue;
      prop.name = `gift-prop-${giftId}`;
      prop.position.set(anchor.position[0], anchor.position[1], anchor.position[2]);
      prop.rotation.y = THREE.MathUtils.degToRad(anchor.rotation_y_deg || 0);
      this.giftsGroup.add(prop);
    }
  }

  private buildGiftPlaceholder(giftId: string): THREE.Group | null {
    const g = new THREE.Group();
    if (giftId === "flowers") {
      const vase = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.036, 0.13, 14),
        new THREE.MeshStandardMaterial({ color: 0xfef8f2, roughness: 0.35 }),
      );
      vase.position.y = 0.065;
      g.add(vase);
      const blossomMat = new THREE.MeshStandardMaterial({ color: 0xf06d9a, roughness: 0.6 });
      const leafMat = new THREE.MeshStandardMaterial({ color: 0x6ea872, roughness: 0.7 });
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.04, 10), leafMat);
      stem.position.y = 0.135;
      g.add(stem);
      [
        [0, 0.175, 0],
        [0.032, 0.16, 0.016],
        [-0.028, 0.158, -0.018],
      ].forEach(([x, y, z]) => {
        const rose = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8), blossomMat);
        rose.position.set(x, y, z);
        g.add(rose);
      });
      return g;
    }
    if (giftId === "meruru_fig") {
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.058, 0.018, 14),
        new THREE.MeshStandardMaterial({ color: 0xf6c5da, roughness: 0.4 }),
      );
      base.position.y = 0.009;
      g.add(base);
      const body = new THREE.Mesh(
        new THREE.ConeGeometry(0.042, 0.14, 12),
        new THREE.MeshStandardMaterial({ color: 0xff8ab8, roughness: 0.45 }),
      );
      body.position.y = 0.088;
      g.add(body);
      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.034, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0xffe4d6, roughness: 0.5 }),
      );
      head.position.y = 0.17;
      g.add(head);
      return g;
    }
    if (giftId === "star_pillow") {
      const pillow = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.09, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xffe07d, roughness: 0.85 }),
      );
      pillow.position.y = 0.045;
      pillow.rotation.y = Math.PI / 4;
      g.add(pillow);
      return g;
    }
    if (giftId === "game_box") {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.11, 0.14),
        new THREE.MeshStandardMaterial({ color: 0x8f74c4, roughness: 0.45 }),
      );
      box.position.y = 0.055;
      g.add(box);
      const ribbon = new THREE.Mesh(
        new THREE.BoxGeometry(0.186, 0.025, 0.146),
        new THREE.MeshStandardMaterial({ color: 0xffb3cd, roughness: 0.4 }),
      );
      ribbon.position.y = 0.065;
      g.add(ribbon);
      return g;
    }
    return null;
  }

  public getRoomAnchors(): RoomAnchorsV2 | null {
    return this.roomAnchors;
  }

  public getPeriodAnchor(periodId: string) {
    return this.roomAnchors?.period_anchors?.find((p) => p.period_id === periodId) || null;
  }

  public setClickHandler(
    cb: ((hit: { type: "kirino"; part: "head" | "face" | "body" } | { type: "furniture"; item: string }) => void) | null
  ): void {
    this.clickHandler = cb;
  }

  public setTimeAtmosphere(mode: TimeAtmosphereMode): void {
    this.roomTimeMode = mode;
    const resolved: WindowSkyMood = mapTimeModeToWindowSky(mode);
    this.applyWindowSky(resolved);

    const { dir, hemi, ambient, rim } = this.sceneLights;
    if (!this.scene || !this.renderer) return;

    if (this.petMode) {
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
    } else if (resolved === "morning") {
      this.scene.background = new THREE.Color(0xfae8dc);
      this.renderer.setClearColor(0xfae8dc, 1);
      dir?.color.setHex(0xffdfc4);
      if (dir) dir.intensity = 1.25;
      hemi?.color.setHex(0xffe9d8);
      hemi?.groundColor.setHex(0xe6c8d8);
      if (hemi) hemi.intensity = 0.8;
      ambient?.color.setHex(0xfff1e4);
      if (ambient) ambient.intensity = 0.42;
      rim?.color.setHex(0xffc8d8);
      if (rim) rim.intensity = 0.35;
    } else if (resolved === "sunset") {
      this.scene.background = new THREE.Color(0xf4d8c8);
      this.renderer.setClearColor(0xf4d8c8, 1);
      dir?.color.setHex(0xffb98a);
      if (dir) dir.intensity = 1.15;
      hemi?.color.setHex(0xffd0b4);
      hemi?.groundColor.setHex(0xc494aa);
      if (hemi) hemi.intensity = 0.72;
      ambient?.color.setHex(0xffddc4);
      if (ambient) ambient.intensity = 0.38;
      rim?.color.setHex(0xff96b6);
      if (rim) rim.intensity = 0.48;
    } else if (resolved === "night") {
      this.scene.background = new THREE.Color(0x1e1b30);
      this.renderer.setClearColor(0x1e1b30, 1);
      dir?.color.setHex(0x9cb4f0);
      if (dir) dir.intensity = 0.5;
      hemi?.color.setHex(0x7d8ec9);
      hemi?.groundColor.setHex(0x3b314f);
      if (hemi) hemi.intensity = 0.44;
      ambient?.color.setHex(0x8e98c8);
      if (ambient) ambient.intensity = 0.28;
      rim?.color.setHex(0xc6a8e8);
      if (rim) rim.intensity = 0.3;
    } else {
      this.scene.background = new THREE.Color(0xf6ede4);
      this.renderer.setClearColor(0xf6ede4, 1);
      dir?.color.setHex(0xfffaf2);
      if (dir) dir.intensity = 1.35;
      hemi?.color.setHex(0xfff9f5);
      hemi?.groundColor.setHex(0xf2dce6);
      if (hemi) hemi.intensity = 0.85;
      ambient?.color.setHex(0xfff8f4);
      if (ambient) ambient.intensity = 0.45;
      rim?.color.setHex(0xffd8e8);
      if (rim) rim.intensity = 0.35;
    }
  }

  public async playVrmaByFile(file: string, expression?: string): Promise<void> {
    const model = this.model;
    const request = ++this.motionRequest;
    if (!model?.vrm) return;
    if (!file || (file === "idle_loop.vrma" && model.hasIdle)) {
      model.returnToIdle();
      if (expression) await model.playEmotion(expression);
      return;
    }
    const revision = model.emotionRevision;
    const anim = await loadVRMAnimation(`/animations/${file}`);
    if (request !== this.motionRequest || model !== this.model ||
        revision !== model.emotionRevision || !model.vrm) return;
    if (expression) void model.playEmotion(expression);
    if (!anim) return;
    if (file === "idle_loop.vrma") {
      await model.loadAnimation(anim, file);
    } else {
      await model.playAnimation(anim, file);
    }
  }

  private getTargetPixelRatio(): number {
    const raw = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    return Math.min(Math.max(raw, 1), this.petMode ? 1.5 : 1.75);
  }

  public setPetMode(enabled: boolean): void {
    const next = Boolean(enabled);
    this.petMode = next;
    this.renderer?.setPixelRatio(this.getTargetPixelRatio());
    if (this.room?.room) {
      this.room.room.visible = !next;
    }
    if (next) {
      if (this.scene) this.scene.background = null;
      this.renderer?.setClearColor(0x000000, 0);
      this.applyPetCamera();
    } else {
      this.setTimeAtmosphere(this.roomTimeMode);
      this.setCameraPreset("room");
    }
  }

  public isPetMode(): boolean {
    return this.petMode;
  }

  private applyPetCamera(): void {
    if (!this.camera || !this.cameraControls) return;
    this.camera.fov = 38;
    // Frame Kirino slightly lower in the 380x560 pet window so ~120px of clear space stays
    // above her head for speech bubbles while her shoes remain cleanly above the bottom toolbar.
    this.camera.position.set(0.0, 1.06, 3.35);
    this.cameraControls.target.set(0.0, 0.88, 0.0);
    this.cameraControls.minDistance = 1.0;
    this.cameraControls.maxDistance = 4.6;
    this.cameraControls.minAzimuthAngle = -Math.PI;
    this.cameraControls.maxAzimuthAngle = Math.PI;
    this.cameraControls.minPolarAngle = 0.25;
    this.cameraControls.maxPolarAngle = Math.PI / 2 + 0.12;
    this.camera.updateProjectionMatrix();
    this.cameraControls.update();
  }

  public isPointerOverKirino(clientX: number, clientY: number): boolean {
    if (!this.camera || !this.renderer || !this.model?.vrm?.scene) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return false;
    }
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const hits = rc.intersectObject(this.model.vrm.scene, true);
    return hits.length > 0;
  }

  public setCameraPreset(mode: CameraPresetName): void {
    if (this.petMode && mode === "room") {
      this.applyPetCamera();
      return;
    }
    if (!this.camera || !this.cameraControls) return;
    const isPortrait = this.camera.aspect < 0.85;
    if (mode === "closeup") {
      this.camera.fov = isPortrait ? 35 : 28;
      // Leave enough width to see a raised hand on narrow portrait screens.
      const distance = isPortrait ? THREE.MathUtils.clamp(1.2 / this.camera.aspect, 2.15, 2.9) : 1.85;
      this.camera.position.set(0.04, 1.32, distance);
      this.cameraControls.target.set(0, 1.2, 0);
      this.cameraControls.minAzimuthAngle = -0.62;
      this.cameraControls.maxAzimuthAngle = 0.62;
    } else if (this.roomVersion === "v2") {
      const anchors = this.roomAnchors || DEFAULT_ROOM_ANCHORS_V2;
      const presetKey =
        mode === "room"
          ? isPortrait
            ? "mobile_portrait"
            : "desktop_default"
          : mode;
      const spec = anchors.cameras[presetKey] || anchors.room.default_camera;
      this.camera.fov = spec.fov_v_deg;
      this.camera.position.set(spec.position[0], spec.position[1], spec.position[2]);
      this.cameraControls.target.set(spec.target[0], spec.target[1], spec.target[2]);
      this.cameraControls.minDistance = 0.9;
      this.cameraControls.maxDistance = 5.6;
      const isFocusedView =
        presetKey === "focus_closet" ||
        presetKey === "focus_desk_window" ||
        presetKey === "focus_bed_coffee";
      this.cameraControls.minAzimuthAngle = isFocusedView ? -1.45 : -0.62;
      this.cameraControls.maxAzimuthAngle = isFocusedView ? 1.45 : 0.62;
      this.cameraControls.minPolarAngle = 0.36;
      this.cameraControls.maxPolarAngle = Math.PI / 2 - 0.04;
      this.camera.updateProjectionMatrix();
      this.cameraControls.update();
      return;
    } else if (this.roomVersion === "v1") {
      this.camera.fov = isPortrait ? 52 : 40;
      if (isPortrait) {
        // Raised and pulled forward slightly so the south sofa backrest never clips Kirino's shoes.
        this.camera.position.set(0.04, 1.92, 3.06);
        this.cameraControls.target.set(0.0, 0.93, -0.06);
      } else {
        // Exact room_anchors.json default_camera shifted by room offset (-0.04, 0, +0.18).
        this.camera.position.set(0.06, 1.78, 3.04);
        this.cameraControls.target.set(0.02, 0.95, -0.06);
      }
      this.cameraControls.minDistance = 1.0;
      this.cameraControls.maxDistance = 4.6;
      this.cameraControls.minAzimuthAngle = -0.56;
      this.cameraControls.maxAzimuthAngle = 0.56;
      this.cameraControls.minPolarAngle = 0.42;
      this.cameraControls.maxPolarAngle = Math.PI / 2 - 0.05;
      this.camera.updateProjectionMatrix();
      this.cameraControls.update();
      return;
    } else {
      this.camera.fov = isPortrait ? 43 : 35;
      this.camera.position.set(isPortrait ? -0.34 : -0.48, 1.44, isPortrait ? 4.05 : 3.55);
      this.cameraControls.target.set(0.0, 0.9, -0.18);
    }
    this.cameraControls.minPolarAngle = 0.48;
    this.cameraControls.maxPolarAngle = Math.PI / 2 - 0.05;
    this.camera.updateProjectionMatrix();
    this.cameraControls.update();
  }

  public getKirinoScreenAnchor(): {
    x: number;
    y: number;
    headTopY: number;
    headRadiusPx: number;
    visible: boolean;
  } | null {
    if (!this.camera || !this.renderer || !this.model?.vrm) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    const headNode =
      this.model.vrm.humanoid.getNormalizedBoneNode("head") ||
      this.model.vrm.humanoid.getRawBoneNode("head");
    const headWorld = headNode
      ? headNode.getWorldPosition(new THREE.Vector3())
      : new THREE.Vector3(0, 1.34, 0);

    const headCenterNdc = headWorld.clone().add(new THREE.Vector3(0, 0.08, 0)).project(this.camera);
    const headTopNdc = headWorld.clone().add(new THREE.Vector3(0, 0.24, 0)).project(this.camera);
    const headSideNdc = headWorld.clone().add(new THREE.Vector3(0.22, 0.08, 0)).project(this.camera);

    const visible = headCenterNdc.z >= -1 && headCenterNdc.z <= 1;
    const x = rect.left + ((headCenterNdc.x + 1) / 2) * rect.width;
    const y = rect.top + ((1 - headCenterNdc.y) / 2) * rect.height;
    const headTopY = rect.top + ((1 - headTopNdc.y) / 2) * rect.height;
    const sideX = rect.left + ((headSideNdc.x + 1) / 2) * rect.width;
    const headRadiusPx = Math.max(36, Math.min(130, Math.abs(sideX - x)));

    return { x, y, headTopY, headRadiusPx, visible };
  }

  public unloadRoom(): void {
    this.hiddenClosetParts = {};
    this.lampPointLight = undefined;
    this.closetPointLight = undefined;
    this.lampShadeMaterials = [];
    this.pcScreenMaterials = [];
    this.windowSkyMeshes = [];
    this.curtainNodes = { openScaleZ: 0.42, closedScaleZ: 1.0 };
    this.giftsGroup = undefined;
    if (this.room?.room) {
      this.scene!.remove(this.room.room);
      // TODO if we don't dispose and create a new geometry then it seems like the performance gets slower
      for (const item of this.roomBVHHelperGroup.children) {
        if (item instanceof MeshBVHHelper) {
          try {
            // @ts-ignore
            const geometry = item.geometry;
            geometry?.dispose();
            for (const key in geometry?.attributes) {
              geometry?.deleteAttribute(key);
            }
          } catch (e) {
            console.error("error disposing room geometry", e);
          }
        }
      }
      this.scene!.remove(this.roomBVHHelperGroup);
    }
  }

  // probably too slow to use
  // but fun experiment. maybe some use somewhere for tiny splats ?
  public loadSplat(url: string) {
    if (!this.room) {
      this.room = new Room();
    }
    return this.room.loadSplat(url).then(async () => {
      console.log("splat loaded");
      if (!this.room?.splat) return;

      this.room.splat.position.set(0, 4, 0);
      this.room.splat.rotation.set(0, 0, Math.PI);
      this.scene!.add(this.room.splat);
    });
  }

  // TODO use the bvh worker to generate the bvh / bounds tree
  // TODO run this in its own loop to keep the bvh in sync with animation
  // TODO investigate if we can get speedup using parallel bvh generation
  public async regenerateBVHForModel() {
    if (!this.modelMeshHelper) return;

    this.modelBVHGenerator!.generate(this.modelMeshHelper!.geometry);

    if (!this.modelMeshHelper!.geometry.boundsTree) {
      this.modelMeshHelper!.geometry.computeBoundsTree();
    } else {
      this.modelMeshHelper!.geometry.boundsTree.refit();
    }

    this.modelBVHHelper!.update();
  }

  public onSelect(event: XRInputSourceEvent) {
    console.log("onSelect", event);
    console.log("onSelect", event.inputSource);
    console.log("onSelect", event.inputSource.hand);
    console.log("onSelect", event.inputSource.handedness);
    console.log("onSelect", event.inputSource.gripSpace);
    console.log("onSelect", event.inputSource.targetRayMode);
    console.log("onSelect", event.inputSource.targetRaySpace);
  }

  public doublePinchHandler() {
    const cam = this.renderer!.xr.getCamera();

    const avgControllerPos = new THREE.Vector3()
      .addVectors(this.controller1!.position, this.controller2!.position)
      .multiplyScalar(0.5);

    const directionToControllers = new THREE.Vector3()
      .subVectors(avgControllerPos, cam.position)
      .normalize();

    const controller1Distance = cam.position.distanceTo(
      this.controller1!.position,
    );
    const controller2Distance = cam.position.distanceTo(
      this.controller2!.position,
    );
    const avgControllerDistance =
      (controller1Distance + controller2Distance) / 2;

    const distanceScale = 1;
    const d = 0.7 + avgControllerDistance * distanceScale;

    const pos = new THREE.Vector3().addVectors(
      cam.position,
      directionToControllers.multiplyScalar(d),
    );

    this.igroup!.position.copy(pos);
    this.igroup!.lookAt(cam.position);
  }

  /**
   * canvasの親要素を参照してサイズを変更する
   */
  public resize() {
    if (!this.renderer) return;

    const parentElement = this.renderer.domElement.parentElement;
    if (!parentElement) return;

    this.renderer.setPixelRatio(this.getTargetPixelRatio());
    this.renderer.setSize(
      parentElement.clientWidth,
      parentElement.clientHeight,
    );

    this.camera!.aspect =
      parentElement.clientWidth / parentElement.clientHeight;
    this.camera!.updateProjectionMatrix();
  }

  public resizeChatMode(on: boolean) {
    if (!this.renderer) return;

    const parentElement = this.renderer.domElement.parentElement;
    if (!parentElement) return;

    this.renderer.setPixelRatio(this.getTargetPixelRatio());

    let width = parentElement.clientWidth;
    let height = parentElement.clientHeight;
    if (on) {
      width = width / 2;
      height = height / 2;
    }

    this.renderer.setSize(width, height);

    if (!this.camera) return;
    this.camera.aspect =
      parentElement.clientWidth / parentElement.clientHeight;
    this.camera.updateProjectionMatrix();
  }

  /**
   * VRMのheadノードを参照してカメラ位置を調整する
   */
  public resetCamera() {
    if (this.petMode) {
      this.applyPetCamera();
      return;
    }
    if (this.room?.room) {
      this.setCameraPreset("room");
      return;
    }
    const headNode = this.model?.vrm?.humanoid.getNormalizedBoneNode("head");

    if (headNode) {
      const headPos = headNode.getWorldPosition(new THREE.Vector3());
      this.camera?.position.set(
        this.camera.position.x,
        headPos.y,
        this.camera.position.z,
      );
      this.cameraControls?.target.set(headPos.x, headPos.y, headPos.z);
      this.cameraControls?.update();
    }
  }

  public resetCameraLerp() {
    // y = 1.3 is from initial setup position of camera
    const newPosition = new THREE.Vector3(
      this.camera?.position.x,
      1.3,
      this.camera?.position.z,
    );
    this.camera?.position.lerpVectors(this.camera?.position, newPosition, 0);
    // this.cameraControls?.target.lerpVectors(this.cameraControls?.target,headWPos,0.5);
    // this.cameraControls?.update();
  }

  public hslToRgb(h: number, s: number, l: number) {
    let r, g, b;

    if (s == 0) {
      r = g = b = l; // achromatic
    } else {
      function hue2rgb(p: number, q: number, t: number) {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      }

      var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      var p = 2 * l - q;

      r = hue2rgb(p, q, h + 1 / 3);
      g = hue2rgb(p, q, h);
      b = hue2rgb(p, q, h - 1 / 3);
    }

    return parseInt(
      `0x` +
        [r * 255, g * 255, b * 255]
          .map(Math.floor)
          .map((v) => v.toString(16).padStart(2, "0"))
          .join(""),
    );
  }

  // itype: 0 = amica, 1 = room
  public createBallAtPoint(point: THREE.Vector3, itype: number = 0) {
    return;
    const distance = point.distanceTo(this.camera?.position as THREE.Vector3);
    const s = 5;
    const h = distance * s - Math.floor(distance * s);

    const getAmicaColor = () => {
      return this.hslToRgb(h, 1, 0.5);
    };
    const getRoomColor = () => {
      return this.hslToRgb(h, 0.1, 0.4);
    };

    const color = itype == 0 ? getAmicaColor() : getRoomColor();

    const ballMaterial = new THREE.MeshBasicMaterial({
      color,
    });

    const ballGeometry = new THREE.SphereGeometry(0.005, 16, 16);
    const ball = new THREE.Mesh(ballGeometry, ballMaterial);
    ball.position.copy(point);
    this.scene!.add(ball);

    setTimeout(() => {
      this.scene!.remove(ball);
    }, 10000);
  }

  public updateHands() {
    const handle = (hand: THREE.Group, jointMeshes: THREE.Mesh[]) => {
      // @ts-ignore
      if (hand.joints) {
        let i = 0;
        for (const name of joints) {
          // @ts-ignore
          const joint = hand?.joints[name];
          if (!joint) {
            break; // if one isnt found then they all wont be found
          }
          const mesh = jointMeshes[i];
          mesh.position.setFromMatrixPosition(joint.matrix);
          mesh.quaternion.setFromRotationMatrix(joint.matrix);
          ++i;
        }
      }
    };

    if (this.hand1) handle(this.hand1, this.jointMeshes1);
    if (this.hand2) handle(this.hand2, this.jointMeshes2);
  }

  public updateRaycasts() {
    const checkIntersection = (closestPart: THREE.Object3D) => {
      try {
        if (this.modelTargets.length > 0) {
          this.intersectsModel = this.raycaster.intersectObjects(
            this.modelTargets,
            true,
          );
        }
        if (this.roomTargets.length > 0) {
          this.intersectsRoom = this.raycaster.intersectObjects(
            this.roomTargets,
            true,
          );
        }
      } catch (e) {
        // if the models get removed from scene during raycast then this will throw an error
        console.error("intersectObjects error", e);
        return;
      }

      const highlightClosestBone = (point: THREE.Vector3) => {
        if (!this.model?.vrm) {
          return;
        }

        let vec3 = new THREE.Vector3(); // tmp

        let closestBone = null;
        let mindist = Number.MAX_VALUE;
        let closestname = "";

        for (const bone of amicaBones) {
          const node = this.model?.vrm?.humanoid.getNormalizedBoneNode(bone);
          if (!node) continue;

          const dist = point.distanceTo(node.getWorldPosition(vec3));
          if (dist < mindist) {
            mindist = dist;
            closestBone = node;
            closestname = bone;
          }
        }

        if (closestBone) {
          closestPart.position.copy(closestBone.getWorldPosition(vec3));
          closestPart.scale.setScalar(0.1);
          // closestPart.visible = true;
          // console.log('closest bone', closestname);
        }
      };

      const handleAmicaIntersection = (point: THREE.Vector3) => {
        highlightClosestBone(point);
      };

      // check which object is closer
      // TODO clean this up
      if (this.intersectsModel.length > 0 && this.intersectsRoom.length > 0) {
        if (
          this.intersectsModel[0].distance < this.intersectsRoom[0].distance
        ) {
          handleAmicaIntersection(this.intersectsModel[0].point);
        } else {
          this.createBallAtPoint(this.intersectsRoom[0].point, 1);
        }
      } else if (this.intersectsModel.length > 0) {
        handleAmicaIntersection(this.intersectsModel[0].point);
      } else if (this.intersectsRoom.length > 0) {
        this.createBallAtPoint(this.intersectsRoom[0].point, 1);
      }
    };

    if (!this.usingController1 && !this.usingController2) {
      this.raycaster.setFromCamera(this.mouse, this.camera!);
      checkIntersection(this.closestPart1!);
    }

    const handleController = (
      controller: THREE.Group,
      closestPart: THREE.Object3D,
    ) => {
      this.raycasterTempM.identity().extractRotation(controller.matrixWorld);
      this.raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
      this.raycaster.ray.direction
        .set(0, 0, -1)
        .applyMatrix4(this.raycasterTempM);
      checkIntersection(closestPart);
    };

    const handleHand = (joints: THREE.Mesh[], closestPart: THREE.Object3D) => {
      for (const joint of joints) {
        const m = joint.matrixWorld;
        this.raycasterTempM.identity().extractRotation(m);
        this.raycaster.ray.origin.setFromMatrixPosition(m);
        this.raycaster.ray.direction
          .set(0, -1, 0)
          .applyMatrix4(this.raycasterTempM);

        checkIntersection(closestPart);
      }
    };

    if (this.hand1) {
      handleHand(this.jointMeshes1, this.closestPart1!);
    } else if (this.controller1) {
      handleController(this.controller1, this.closestPart1!);
    }
    if (this.hand2) {
      handleHand(this.jointMeshes2, this.closestPart2!);
    } else if (this.controller2) {
      handleController(this.controller2, this.closestPart2!);
    }
  }

  // thx @ke456-png :)
  public applyWind(dir: THREE.Vector3, strength: number) {
    this.model?.vrm?.springBoneManager?.joints.forEach((e) => {
      e.settings.gravityDir = dir;
      e.settings.gravityPower = strength;
    });
  }

  public async loadScenario(url: string) {
    "use strict";

    this.scenarioLoading = true;
    const res = await fetch(url);
    const classCode = await res.text();

    const ClassDefinition = new Function(`return ${classCode}`)();

    this.scenario = new ClassDefinition({
      scope: this,
      THREE,
    });

    await this.scenario.setup();
    this.scenarioLoading = false;
  }

  public update(time?: DOMHighResTimeStamp, frame?: XRFrame) {
    let utime = performance.now(); // count total update time

    // WebXR: quick exit until setup finishes
    // if (!this.isReady) return;
    // if (!this.scenario || this.scenarioLoading) return;

    const delta = this.clock.getDelta();

    this.elapsedMsSlow += delta;
    this.elapsedMsMid += delta;

    this.updateHands();

    this.stats!.update();

    let ptime = performance.now();

    // Temp Disable : WebXR
    // ptime = performance.now();
    // try {
    //   this.scenario.update(delta);
    // } catch (e) {
    //   console.error("scenario update error", e);
    // }
    // this.scenarioMsPanel.update(performance.now() - ptime, 100);
    
    // Temp Disable : WebXR
    // ptime = performance.now();
    // try {
    //   this.physicsWorld.stepSimulation(delta, 10);
    // } catch (e) {
    //   console.error("physics update error", e);
    // }
    // this.physicsMsPanel.update(performance.now() - ptime, 100);

    ptime = performance.now();
    try {
      this.model?.update(delta);
      this.room?.mixer?.update(delta);
      if (this.hiddenClosetProgress !== this.hiddenClosetTarget) {
        const step = Math.max(0, Math.min(delta, 0.08)) * 0.85;
        if (this.hiddenClosetProgress < this.hiddenClosetTarget) {
          this.hiddenClosetProgress = Math.min(this.hiddenClosetTarget, this.hiddenClosetProgress + step);
        } else {
          this.hiddenClosetProgress = Math.max(this.hiddenClosetTarget, this.hiddenClosetProgress - step);
        }
        this.applyHiddenClosetPose(this.hiddenClosetProgress);
      }
      if (this.curtainProgress !== this.curtainTarget) {
        const step = Math.max(0, Math.min(delta, 0.08)) * 1.35;
        if (this.curtainProgress < this.curtainTarget) {
          this.curtainProgress = Math.min(this.curtainTarget, this.curtainProgress + step);
        } else {
          this.curtainProgress = Math.max(this.curtainTarget, this.curtainProgress - step);
        }
        this.applyCurtainPose(this.curtainProgress);
      }
    } catch (e) {
      console.error("model update error", e);
    }

    this.modelMsPanel.update(performance.now() - ptime, 40);

    ptime = performance.now();
    try {
      this.cameraControls?.update();
      this.renderer!.render(this.scene!, this.camera!);
    } catch (e) {
      console.error("render error", e);
    }
    this.renderMsPanel.update(performance.now() - ptime, 100);

    // Temp Disable : WebXR
    // this.room?.splat?.update(this.renderer, this.camera);
    // this.room?.splat?.render();

    if (this.isPinching1 && this.isPinching2) {
      this.doublePinchHandler();
    }

    if (this.elapsedMsMid > 1 / 30) {
      /*
      const dir = this.
      this.applyWind(
        new THREE.Vector3(0, 1, 0),
        (Math.sin(this.clock.elapsedTime * Math.PI / 3) + 1) * 0.3
      );
      */

      ptime = performance.now();
      this.updateRaycasts();
      this.raycastMsPanel.update(performance.now() - ptime, 100);

      this.elapsedMsMid = 0;
    }

    if (this.elapsedMsSlow > 1) {
      // updating the texture for this is very slow
      ptime = performance.now();
      // @ts-ignore
      this.statsMesh!.material.map.update();
      // @ts-ignore
      this.guiMesh!.material.map.update();
      this.statsMsPanel.update(performance.now() - ptime, 100);

      // TODO run this in a web worker
      // ideally parallel version
      ptime = performance.now();
      // this.regenerateBVHForModel();
      this.bvhMsPanel.update(performance.now() - ptime, 100);
      this.elapsedMsSlow = 0;
    }

    if (this.sendScreenshotToCallback && this.screenshotCallback) {
      this.renderer!.domElement.toBlob(this.screenshotCallback, "image/jpeg");
      this.sendScreenshotToCallback = false;
    }

    this.updateMsPanel.update(performance.now() - utime, 40);
  }

  public startStreaming(videoElement: HTMLVideoElement) {
    if (!this.renderer) return;
  
    // Create a stream from the renderer's canvas
    const stream = this.renderer.domElement.captureStream(60); // 60 FPS for smooth streaming

    this.videoStream = stream;
  
    // Assign the stream to the provided video element for live view
    videoElement.srcObject = stream;
    videoElement.play();

    console.log("Start streaming!")
  }

  public stopStreaming() {
    if (!this.videoStream) return;

    // Stop all tracks on the stream to end streaming
    this.videoStream.getTracks().forEach((track: { stop: () => any; }) => track.stop());
    this.videoStream = null; // Clear the stream reference

    console.log("Streaming stopped!");
}
  

  // Method to start recording
  public startRecording() {
    if (!this.renderer) return;

    // Create a stream from the renderer's canvas
    const stream = this.renderer.domElement.captureStream(60); // 30 FPS
    
    // Higher quality and bit rate for better video clarity
    const options = {
      mimeType: 'video/webm;codecs=vp9',
      videoBitsPerSecond: 8000000, // 8 Mbps for higher quality
    };

    this.mediaRecorder = new MediaRecorder(stream, options);

    // Collect data in chunks
    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.recordedChunks.push(event.data);
      }
    };

    // Start recording
    this.mediaRecorder.start();
  }


  // Method to stop recording and trigger callback
  public stopRecording(callback: BlobCallback) {
    if (!this.mediaRecorder) return;

    // Stop recording and create the video blob
    this.mediaRecorder.onstop = () => {
      const recordedBlob = new Blob(this.recordedChunks, { type: 'video/webm' });
      callback(recordedBlob); // Pass the video blob to the callback
      this.recordedChunks = []; // Clear chunks for the next recording
    };

    // Stop the recorder
    this.mediaRecorder.stop();
  }

  public getScreenshotBlob = (callback: BlobCallback) => {
    this.screenshotCallback = callback;
    this.sendScreenshotToCallback = true;
  };
}