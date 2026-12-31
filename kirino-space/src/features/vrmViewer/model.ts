import { MotionPlayer, prepareRoomClip } from "./motionPlayer";
import { isFullExpr } from "@/features/emoteController/fullExpr";
import * as THREE from "three";
import {
  MToonMaterial,
  MToonMaterialLoaderPlugin,
  VRM,
  VRMLoaderPlugin,
  VRMUtils,
} from "@pixiv/three-vrm";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader";
import { VRMAnimation } from "@/lib/VRMAnimation/VRMAnimation";
import { VRMLookAtSmootherLoaderPlugin } from "@/lib/VRMLookAtSmootherLoaderPlugin/VRMLookAtSmootherLoaderPlugin";
import { LipSync } from "@/features/lipSync/lipSync";
import { EmoteController } from "@/features/emoteController/emoteController";
import { ProceduralAnimation } from "@/features/proceduralAnimation/proceduralAnimation";
import { Screenplay } from "@/features/chat/messages";
import { downscaleModelTextures, logTextureInfo } from '@/utils/textureDownscaler';
import { OptimizedGLTFLoader } from '@/utils/gltfOptimizer';
import { GLTFAnalyzer } from '@/utils/gltfAnalyzer';
import { TransparencyOptimizer, checkAndOptimizeTransparency } from '@/utils/transparencyOptimizer';
import { config } from "@/utils/config";

/**
 * 3Dキャラクターを管理するクラス
 */
export class Model {
  public vrm?: VRM | null;
  public mixer?: THREE.AnimationMixer;
  public emoteController?: EmoteController;
  public proceduralAnimation?: ProceduralAnimation;

  private _lookAtTargetParent: THREE.Object3D;
  public _lipSync?: LipSync;
  private pendingSpeech = new Set<() => void>();

  private _motion?: MotionPlayer;
  private _fullExpr = false;
  public emotionRevision = 0;
  public get hasIdle() {
    return this._motion?.hasIdle ?? false;
  }
  public get _currentAction() {
    return this._motion?.current;
  }
  private _restFootBoneY: number = 0.08;
  private _groundVecA = new THREE.Vector3();
  private _groundVecB = new THREE.Vector3();

  constructor(lookAtTargetParent: THREE.Object3D) {
    this._lookAtTargetParent = lookAtTargetParent;
    this._lipSync = new LipSync(new AudioContext());
  }

  public async loadVRM(
    url: string,
    setLoadingProgress: (progress: string) => void,
  ): Promise<void> {
    const loader = new GLTFLoader();
    /*
    const loader = new OptimizedGLTFLoader({
      // Texture optimizations
      skipTextures: true,          // Skip loading textures completely
      maxTextureSize: 512,         // Maximum texture size
      generateMipmaps: false,      // Disable mipmaps
      
      // Geometry optimizations
      skipDraco: true,            // Skip Draco decoder setup
      preserveIndices: false,     // Remove index buffers
      
      // Animation/Material optimizations
      skipAnimations: true,       // Skip loading animations
      simplifyMaterials: true,    // Use simplified materials
      disableNormalMaps: true,    // Disable normal maps
      
      // Performance optimizations
      disposeSourceData: true,    // Clear source data after load
      
      // Optional callbacks for fine-tuning
      onMesh: (mesh) => {
        // Custom mesh optimizations
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      },
      onMaterial: (material) => {
        // Custom material optimizations
        if (material instanceof THREE.MeshStandardMaterial) {
          material.envMapIntensity = 0;
        }
      },
      onTexture: (texture) => {
        // Custom texture optimizations
        texture.encoding = THREE.LinearEncoding;
      },
    });
    */

    // used for debug rendering
    const helperRoot = new THREE.Group();
    helperRoot.renderOrder = 10000;

    // the type of material to use
    // should usually be MToonMaterial
    let materialType: any;
    switch (config("mtoon_material_type")) {
      case "mtoon":
        materialType = MToonMaterial;
        break;
      case "mtoon_node":
        // @ts-ignore
        const { MToonNodeMaterial } = await import("@pixiv/three-vrm/nodes");
        materialType = MToonNodeMaterial;
        break;
      case "meshtoon":
        materialType = THREE.MeshToonMaterial;
        break;
      case "basic":
        materialType = THREE.MeshBasicMaterial;
        break;
      case "depth":
        materialType = THREE.MeshDepthMaterial;
        break;
      case "normal":
        materialType = THREE.MeshNormalMaterial;
        break;
      default:
        console.error("mtoon_material_type not found");
        break;
    }

    if (config("use_webgpu") === "true") {
      // create a WebGPU compatible MToonMaterialLoaderPlugin
      // @ts-ignore
      // TODO currently MToonNodeMaterial is broken in amica
      // materialType = MTonNodeMaterial;
    }

    loader.register((parser) => {
      const options: any = {
        lookAtPlugin: new VRMLookAtSmootherLoaderPlugin(parser),
        mtoonMaterialPlugin: new MToonMaterialLoaderPlugin(parser, {
          materialType,
        }),
      };

      if (config("debug_gfx") === "true") {
        options.helperRoot = helperRoot;
      }

      return new VRMLoaderPlugin(parser, options);
    });

    return new Promise((resolve, reject) => {
      loader.load(
        url,
        async (gltf) => {
          // Temp Disable : WebXR
          // setLoadingProgress("Processing VRM");

          /*
          {
            const analyzer = new GLTFAnalyzer();
            const stats = analyzer.analyzeModel(gltf);
            console.log('Model Statistics:', stats);
            const suggestions = analyzer.suggestOptimizations(stats);
            console.log('Optimization Suggestions:', suggestions);
          }
          {
            // Or for more control:
            const optimizer = new TransparencyOptimizer();
            const stats = optimizer.analyzeTransparency(gltf);
            console.log('Transparency analysis:', stats);
            // Check for issues
            const issues = optimizer.logTransparencyIssues();
            console.log('Transparency issues:', issues);

            // Apply optimizations
            optimizer.optimizeTransparency(gltf, {
              disableTransparency: true,     // Completely disable all transparency
              minAlphaThreshold: 0.9,        // Convert nearly opaque materials to fully opaque
              convertToAlphaTest: false,      // Convert transparency to alphaTest where possible
              alphaTestThreshold: 0.5        // Threshold for alphaTest conversion
            });
          }
          */

          const vrm = (this.vrm = gltf.userData.vrm);
          vrm.scene.name = "VRMRoot";

          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.removeUnnecessaryJoints(gltf.scene);

          // await downscaleModelTextures(gltf, 128);

          const mtoonDebugMode = config("mtoon_debug_mode");
          vrm.scene.traverse((obj: any) => {
            obj.frustumCulled = false;

            if (mtoonDebugMode !== "none") {
              if (obj.material) {
                if (Array.isArray(obj.material)) {
                  obj.material.forEach((mat: any) => {
                    if (mat.isMToonMaterial) {
                      mat.debugMode = mtoonDebugMode;
                    }
                  });
                } else {
                  if (obj.material.isMToonMaterial) {
                    obj.material.debugMode = mtoonDebugMode;
                  }
                }
              }
            }
          });

          // this.setTransparency(0.5);

          if (config("debug_gfx") === "true") {
            vrm.scene.add(helperRoot);
          }

          // TODO this causes helperRoot to be rendered to side
          // VRMUtils.rotateVRM0(vrm);
          // hacky fix
          if (vrm.meta?.metaVersion === "0") {
            vrm.scene.rotation.y = Math.PI;
            helperRoot.rotation.y = Math.PI;
          }

          this.mixer = new THREE.AnimationMixer(vrm.scene);
          this._motion = new MotionPlayer(this.mixer);
          this._fullExpr = isFullExpr(vrm);

          this.emoteController = new EmoteController(
            vrm,
            this._lookAtTargetParent,
          );

          this.proceduralAnimation = new ProceduralAnimation(vrm);

          // Record exact rest-pose ankle/foot height while VRM stands at y=0 so animations can never float
          vrm.scene.position.set(0, 0, 0);
          vrm.scene.updateMatrixWorld(true);
          const lf = vrm.humanoid.getNormalizedBoneNode("leftFoot") || vrm.humanoid.getRawBoneNode("leftFoot");
          const rf = vrm.humanoid.getNormalizedBoneNode("rightFoot") || vrm.humanoid.getRawBoneNode("rightFoot");
          if (lf && rf) {
            const ly = lf.getWorldPosition(this._groundVecA).y;
            const ry = rf.getWorldPosition(this._groundVecB).y;
            this._restFootBoneY = Math.min(ly, ry);
          }

          resolve();
        },
        (xhr) => {
          // Temp Disable : WebXR
          // setLoadingProgress(
          //   `${Math.floor((xhr.loaded / xhr.total) * 10000) / 100}% loaded`,
          // );
        },
        (error) => {
          reject(error);
        },
      );
    });
  }

  public setTransparency(opacity: number) {
    if (! this.vrm) {
      return;
    }

    this.vrm.scene.traverse((obj: any) => {
      obj.frustumCulled = false;

      if (obj.isMesh) {
        if (Array.isArray(obj.material)) {
          obj.material.forEach((mat: any) => {
            mat.transparent = true;
            mat.opacity = opacity;
            mat.alphaTest = 0;
          });
        } else if (obj.material) {
          obj.material.transparent = true;
          obj.material.opacity = opacity;
          obj.material.alphaTest = 0;
        }
      }
    });
  }

  public unLoadVrm() {
    this.pendingSpeech.forEach(finish => finish());
    void this._lipSync?.audio.close().catch(() => {});
    if (this.vrm) {
      this._motion?.dispose();
      this.emoteController?.dispose();
      VRMUtils.deepDispose(this.vrm.scene);
      this.vrm = null;
    }
  }

  /**
   * VRMアニメーションを読み込む
   *
   * https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm_animation-1.0/README.ja.md
   */
  private clipFor(animation: VRMAnimation | THREE.AnimationClip, file: string) {
    if (!this.vrm || !this._motion) throw new Error("Load VRM first");
    const clip = animation instanceof THREE.AnimationClip
      ? animation.clone()
      : animation.createAnimationClip(this.vrm);
    const hips = this.vrm.humanoid.getNormalizedBoneNode("hips");
    if (this._fullExpr && hips && file.endsWith(".vrma")) {
      prepareRoomClip(clip, file, hips.name);
    }
    return clip;
  }

  public async loadAnimation(
    animation: VRMAnimation | THREE.AnimationClip,
    file = "idle_loop.vrma",
  ): Promise<void> {
    const clip = this.clipFor(animation, file);
    this._motion!.setIdle(clip);
  }

  public async playAnimation(
    animation: VRMAnimation | THREE.AnimationClip,
    name: string,
  ): Promise<number> {
    const clip = this.clipFor(animation, name);
    return this._motion!.play(clip, name);
  }

  public returnToIdle() {
    this._motion?.returnToIdle();
  }

  public async playEmotion(expression: string) {
    this.emotionRevision++;
    if (this._fullExpr && /^(angry|sad|surprised|shy|blush)$/i.test(expression)) {
      this.returnToIdle();
    }
    this.emoteController?.playEmotion(expression);
  }

  /**
   * 音声を再生し、リップシンクを行う
   */
  public async speak(buffer: ArrayBuffer, screenplay: Screenplay) {
    void this.playEmotion(screenplay.expression);
    const lips = this._lipSync;
    if (!lips || !this.vrm) return;
    await new Promise<void>(resolve => {
      const finish = () => {
        this.pendingSpeech.delete(finish);
        resolve();
      };
      this.pendingSpeech.add(finish);
      lips.playFromArrayBuffer(buffer, finish).catch(finish);
    });
  }

  public update(delta: number): void {
    if (this._lipSync) {
      const { volume } = this._lipSync.update();
      this.emoteController?.lipSync("aa", volume);
    }

    // Use one time step for the skeleton, expressions and hair after tab suspension.
    const dt = Math.max(0, Math.min(delta, 0.08));
    this._motion?.update(dt);
    if (config("animation_procedural") === "true") {
      this.proceduralAnimation?.update(dt);
    }

    this.emoteController?.update(dt, this._motion?.idleWeight);

    // Strict floor grounding: snap lowest foot to bedroom floor y=0 and prevent horizontal drift onto furniture
    if (this.vrm?.scene) {
      this.vrm.scene.position.set(0, 0, 0);
      this.vrm.scene.updateMatrixWorld(true);
      const lf = this.vrm.humanoid.getNormalizedBoneNode("leftFoot") || this.vrm.humanoid.getRawBoneNode("leftFoot");
      const rf = this.vrm.humanoid.getNormalizedBoneNode("rightFoot") || this.vrm.humanoid.getRawBoneNode("rightFoot");
      const hips = this.vrm.humanoid.getNormalizedBoneNode("hips");
      if (hips) {
        const hx = hips.getWorldPosition(this._groundVecA).x;
        const hz = this._groundVecA.z;
        // Preserve the support foot and normal weight shifts. Only soften
        // excursions near the edge of the rug. No step discontinuity at 1 cm.
        const limit = this._fullExpr ? 0.18 : 0.01;
        this.vrm.scene.position.x = -Math.sign(hx) * Math.max(0, Math.abs(hx) - limit) * 0.85;
        this.vrm.scene.position.z = -Math.sign(hz) * Math.max(0, Math.abs(hz) - limit) * 0.85;
      }
      if (lf && rf) {
        const ly = lf.getWorldPosition(this._groundVecA).y;
        const ry = rf.getWorldPosition(this._groundVecB).y;
        const minFootY = Math.min(ly, ry);
        const dy = minFootY - this._restFootBoneY;
        if (Number.isFinite(dy)) {
          this.vrm.scene.position.y = -dy;
        }
      }
    }
    try {
      this.vrm?.update(dt);
    } finally {
      this.emoteController?.afterUpdate();
    }
  }
}
