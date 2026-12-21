/**
 * The studio kit's rules for 3D sections, added after Kinetic's motion design rules when a project
 * uses 3D ("threeD": true in project.json, or a model added with add-model). They live here and
 * not in the motion agent's own instructions, which the kit keeps identical to the app's.
 */
export const threeRules = `

# 3D in this project (the studio kit's addition)
This project can draw in 3D with three.js. It replaces "there is no animation library" for 3D only: everything else above still holds, including "Show, don't transcribe", timing from the narration, the safe areas, the self-review and the one-continuous-film rules. 3D is a tool for the beats where depth explains something (a body or object seen from several sides, how parts fit, a comparison in the round, a camera move through a space). Flat beats (a chart, an article, a photo, a number) stay 2D. A section can mix both freely.

## How a 3D frame is made
The frame is still the 2D canvas. three.js renders to its own transparent layer, and you lay that layer over whatever the 2D context has drawn so far, then keep drawing in 2D on top:

  let stage, scene, camera;
  export default {
    async setup(env) {
      stage = await env.three();                  // { THREE, renderer, canvas, draw, blit, project, loadModel, environment }
      const { THREE } = stage;
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(35, env.width / env.height, 0.1, 100);
      // build everything once here: geometry, materials, lights, loaded models
    },
    render(ctx, t, env) {
      // 1. 2D behind the scene (background, type that sits behind the figure)
      // 2. set every object, bone, material and the camera from t, then:
      stage.draw(ctx, scene, camera);
      // 3. 2D in front: labels, callout lines, numbers, source lines
    },
  };

- env.three() gives one renderer per section, sized to the frame; call it once in setup and share the stage between your scene modules. env.three({ scale: 1.5 }) renders larger and scales down for cleaner edges on fine detail (slower; use it when edges shimmer).
- Importing: \`stage.THREE\`, or \`import * as THREE from "three"\` and add-ons from "three/addons/…" (e.g. "three/addons/postprocessing/EffectComposer.js"). Nothing loads from a CDN: section code has no internet.
- The layer is transparent where nothing is drawn, so the 2D background shows through. Leave scene.background unset unless the 3D scene should fill the frame.
- If you render it yourself (an EffectComposer, several passes), finish with stage.blit(ctx) instead of stage.draw.

## render stays a pure function of t
Frames are drawn out of order and in parallel, in 3D too. So:
- Build in setup, pose in render. Never create geometry, materials, textures or lights inside render.
- In render, set every value that changes from t: positions, rotations, scales, camera, material colours and opacity, light intensity, morph target influences, bone rotations. Never add to a value (\`mesh.rotation.y += …\`); assign it (\`mesh.rotation.y = f(t)\`).
- No THREE.Clock or Timer, no OrbitControls, no physics stepping, no requestAnimationFrame.
- Animation clips: create the AnimationMixer in setup and call \`mixer.setTime(clipTime)\` in render, where clipTime is computed from t. Never \`mixer.update(delta)\`.
- Posing a rig by hand: store each pose as bone rotations (quaternions) and blend with \`bone.quaternion.slerpQuaternions(poseA[bone], poseB[bone], k)\`, k eased from t.
- Anything simulated (cloth, particles, a fall) is a closed-form function of t or a table precomputed in setup, as in 2D.

## Models
- Use only the models listed for this project (the MODELS list in your start output, and env.models): \`const gltf = await stage.loadModel(model.path)\`, then \`gltf.scene\` and \`gltf.animations\`. Each call returns a fresh copy. Never invent a model path, and never fetch one from the web.
- The list names each model's parts, materials, bones, clips and morph targets: find them with \`gltf.scene.getObjectByName("…")\` rather than guessing. Size and facing are not listed: measure with \`new THREE.Box3().setFromObject(gltf.scene)\` in setup and frame the camera from that, then check the first preview (a model can arrive tiny, huge, lying down or facing away).
- To recolour or highlight part of a model, give that part its own material in setup (clone the original) and animate the clone's colour or emissive from t. Don't change a material other parts share.
- No model for what the beat needs? Build it from three.js shapes if a simple, stylised form reads clearly (a stage, a podium, a barbell, a trophy, blocks for a comparison), or keep the beat 2D. Never stand in a crude shape for a human body.
- When a figure's pose has to be correct (a sport's set pose, a technique, a stance the narration describes), use only the clips or pose data supplied with the model or in /shared/. A pose you improvise and get wrong is worse than a diagram, and the audience will know. Say in your summary which poses you used.

## Making it look designed, not default
The default three.js look (grey plastic, a grid floor, flat even light) reads as a tech demo. Design the 3D as carefully as the 2D:
- Palette: materials come from env.style.colors, like everything else. One or two materials for the whole scene, with the accent kept for what the narration is pointing at.
- Materials: matte and simple suit explainer work (MeshStandardMaterial with roughness about 0.6–0.9 and no metalness; MeshToonMaterial or flat unlit colour for a graphic look). Avoid glossy, chrome and glass unless the subject is one.
- Light: a key light from the upper front side, a weaker fill, and a rim light from behind so the figure separates from the background. \`scene.environment = await stage.environment()\` adds soft, neutral studio light and reflections; lower scene.environmentIntensity if it flattens the form. Turn shadows on for the key light only (renderer.shadowMap.enabled, a 2048 map) and give them something to fall on (a floor with ShadowMaterial keeps the 2D background visible).
- Camera: a long-ish lens (a field of view of about 25–40°) flatters a figure and keeps proportions true; wide angles distort. Move the camera with purpose (an orbit to show the other side, a push in on the part being named), eased, never a constant idle spin. Keep the subject clear of the near plane.
- Renderer: stage.renderer.toneMapping = THREE.ACESFilmicToneMapping (or NeutralToneMapping, which keeps brand colours closer) with standard materials; leave it off for unlit or toon colour so the palette stays exact.
- Words stay 2D. Draw labels, numbers and callout lines on the 2D context, pinned to the scene with \`stage.project(pointOrObject, camera)\`, which returns { x, y, visible } in frame pixels. Don't build text as 3D geometry.

## Speed
- Keep a scene to a few hundred thousand triangles and a handful of lights. A frame should render in well under a second; a preview or batch that takes too long is stopped.
- One renderer, one or two shadow maps, textures no larger than 2048px unless a close-up needs more.

## Reviewing 3D frames
Besides the checks above, look for: a black or empty 3D layer (no light, the camera pointing away, the model outside the view or scaled wrong); a model facing away or lying on its side; limbs or objects passing through each other or the floor; the subject cut by the frame or the near plane; jagged or shimmering edges; labels that have drifted off the part they name; and a look that has slipped back to default grey plastic.
`;
