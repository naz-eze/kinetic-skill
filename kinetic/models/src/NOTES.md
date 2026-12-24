# figure.glb and figure-<division>.glb: stylised physique mannequins

A matte, faceless mannequin with a bodybuilder's proportions, for explainer shorts about poses,
judging and divisions. Fully procedural (no third-party mesh, so no licence to track).

## The divisions

One file per division. All share the skeleton, the part names and the A-pose of the bodybuilder,
so section code written for one works on the others. Each is a `BUILDS` entry in `figure.js`:
the bodybuilder resized (trunk sections, single parts), plus hands, heels and stage wear.

| File | Division | Wear | Hands | Clips |
|------|----------|------|-------|-------|
| figure.glb | Men's Bodybuilding | posing trunks (the plain Pelvis volume) | fists | Relaxed, FrontDoubleBiceps, FrontDoubleBicepsIFBB, FrontLatSpread, SideChest, SideTriceps, AbsAndThighs, BackDoubleBiceps, BackLatSpread |
| figure-classic-physique.glb | Classic Physique (IFBB: Classic Bodybuilding) | Shorts (short, tight) | fists | Relaxed, FrontDoubleBiceps, FrontDoubleBicepsIFBB |
| figure-mens-physique.glb | Men's Physique | Shorts (board shorts to above the knee) | open | Relaxed, MensPhysiqueFront, MensPhysiqueBack |
| figure-womens-bodybuilding.glb | Women's Bodybuilding | Top, Bottoms; barefoot | fists | Relaxed, FrontDoubleBiceps |
| figure-womens-physique.glb | Women's Physique | Top, Bottoms; barefoot | open | Relaxed, FrontDoubleBiceps |
| figure-womens-figure.glb | Figure (IFBB: Body Fitness; also Fitness) | Top, Bottoms; heels | open | Relaxed |
| figure-wellness.glb | Wellness | Top, Bottoms; heels | open | Relaxed, BikiniFront, BikiniBack |
| figure-bikini.glb | Bikini | Top, Bottoms; heels | open | Relaxed, BikiniFront, BikiniBack, WabbaBikiniFront, WabbaBikiniSide |

- Stage wear is its own part ("Shorts", or "Top" and "Bottoms") in a second material, "Garment"
  (#34343A). The women's builds also have a "Hair" part (a bun) in the Figure material.
- Every build is 1.80 m barefoot, so the same camera framing fits all. In heels the figure stands
  7.5 cm taller (1.875 m; the bun reaches 1.883 m), still with the feet on y = 0.
- "MensPhysiqueFront": the figure's left hand resting on the hip, elbow out to the side and a
  little back; the left leg moved slightly to the side; the right arm hanging a little away from
  the body, hand open. The first pose with two different arms: `right: { … }` in `POSES` gives the
  right arm its own angles. The hand on the hip sinks a little into the shorts.
- "MensPhysiqueBack": the same arms with the lats spread wider; the left leg moved slightly back
  and to the side, resting on its toes. The figure still faces +Z in the clip: turn the figure or
  the camera to show the back.
- "BikiniFront": the left hand resting on the hip, the left leg moved slightly to the side with
  the knee straight, the right arm hanging a little away from the body, hand open; chest out.
  The hips stay level (the rig has no hip tilt).
- "WabbaBikiniFront" (bikini only): WABBA's "facilitated basic stance from the front" (Athletes Rulebook Rev 01-2026,
  p.11): legs evenly hip-width apart, knees straight, heels down, left hand on the hip, the right arm slightly bent
  with the forearm vertical and the hand turned out.
- "WabbaBikiniSide" (bikini only): WABBA's side position with the figure's left side to the judges (rulebook p.11): left
  leg bent with the heel raised, right leg straight, hips back, upper body and head turned to the left (pose keys `turn`
  and the new `look`), left arm off the trunk with the forearm vertical, right hand on the waist. For the right-side
  position, mirror the figure in the scene (scale x = -1).
- "BikiniBack": the same hand on the hip and leg to the side, with the lower back a little
  arched; made to be shown from behind.
- The other division poses (quarter turns, the other women's divisions)
  are not made yet: add them to `POSES` and to the build's `clips`.
- Under the board shorts the quads, hamstrings and glutes are still there as parts, hidden. In a
  wide stance they may show through; widen the shorts in `parts()` if so.
- Proportions are not from measurements. Every division's build was sized against stage photos:
  the women's against the comparison photos at julielohre.com/difference-between-physique-divisions,
  men's physique and classic physique against Olympia line-up photos (fitnessvolt.com, setforset.com).

## Regenerate

    node kinetic/models/src/generate.mjs                  # figure.glb only
    node kinetic/models/src/generate.mjs mens-physique    # one build
    node kinetic/models/src/generate.mjs all              # every build
    FIGURE_VERBOSE=1 node kinetic/models/src/generate.mjs   # also lists triangles per part

`generate.mjs` opens headless Chromium (playwright-core and three.js from this repo's
node_modules), runs `figure.js` in the page and writes the bytes GLTFExporter returns. It takes about
a second. After regenerating, run `kinetic add-model <project> figure` again in any project that
uses it: a project keeps its own copy.

Everything to tune is in `figure.js`:
- `parts()`: each muscle group's shape (ellipsoids, rounded boxes, tapered capsules, merged) and
  its mesh cell size. `DETAIL` scales every cell size (higher = fewer triangles).
- `W`: skin weights per part, as a function of bind-pose position.
- `boneTable()`: joints. `POSES`: the poses, as joint angles in degrees (commented there).
  The generator prints where each pose puts the shoulder, elbow, wrist and ankle.

## Conventions
- Metres, Y up, 1.80 m tall, feet on y = 0, centred on x = z = 0, facing +Z.
- "L" is the figure's own left (+X), so it is on the right of the screen in a front view.
- Bind pose: A-pose, arms 45° from the sides, legs straight. Left and right are exact mirrors.
- One material, "Figure" (#F4F1EC, roughness 0.8, metalness 0). To recolour a part, clone it for
  that part.
- Bones are prefixed "Bone" because four parts the brief names (Head, Neck, HandL/R, FootL/R) would
  otherwise share a name with a bone; GLTFLoader renames duplicates ("HandL_1") and
  getObjectByName / animation tracks could then hit the wrong node.

## Bones (23)
BoneHips > BoneSpine > BoneChest > BoneNeck > BoneHead
BoneChest > BoneLatL/R (lat flare: a small turn about Z)
BoneChest > BoneShoulderL/R (collarbone) > BoneUpperArmL/R > BoneUpperArmTwistL/R > BoneForeArmL/R > BoneHandL/R
BoneHips > BoneUpperLegL/R > BoneLowerLegL/R > BoneFootL/R

BoneUpperArm carries the swing of the arm (raise, lower, forward, back) and the deltoid follows
it. BoneUpperArmTwist carries the turn of the arm about its own length; biceps and triceps follow
it. Keeping the two apart stops the deltoid sliding round to the back of the shoulder when the arm
is raised and turned out, as in a double biceps. When posing by hand, put swing on BoneUpperArm
and twist on BoneUpperArmTwist.

## Parts (39)
Muscle groups: Traps, DeltoidL/R, PecL/R, LatL/R, Abs, ObliquesL/R, LowerBack, BicepsL/R,
TricepsL/R, ForearmL/R, GluteL/R, QuadL/R, HamstringL/R, CalfL/R.
Neutral volumes: Head, Neck, Torso (ribcage, waist, collarbone yoke), Pelvis (posing-trunks
volume), TeresL/R (rear shoulder-blade muscles, between lat, trap and rear deltoid), ArmL/R (the
core of the arm: elbow, wrist, inner arm), LegL/R (the core of the leg: inner thigh, knee, shin),
HandL/R (fists), FootL/R.

Each part is its own closed volume, overlapping its neighbours. The creases between muscles are
where volumes cross, so nothing depends on colour. ArmL/R and LegL/R are skinned across the elbow,
knee, wrist and ankle; muscles mostly ride one bone and overlap at the joints.

## Clips (each 1 s, a held pose: keys at 0 and 1 for every bone, plus BoneHips.position)
- "Relaxed": front relaxed stance, arms about 17° off the sides, elbows slightly bent, lats
  lightly flared, toes a little out.
- "FrontDoubleBiceps": feet shoulder width (ankles 0.40 m apart), toes out about 12°; upper arms
  3° above level; elbows bent to about 67° between upper arm and forearm; wrists curled in 40°;
  fists beside the head at crown height; collarbones raised, chest lifted, lats flared.
- "FrontDoubleBicepsIFBB": the same arms with the upper arms level, and the IFBB stance ("one leg
  40-50 cm forward and to the side"): the figure's left leg is out 13° and forward 17°, toes turned
  out, foot pitched slightly onto its front; the right knee bends a little so both feet stay on the
  floor. Set with `lead: { out, fwd, turn, knee, footPitch }` in `POSES`; the only pose that is not
  mirrored.
- "FrontLatSpread": the IFBB stance ("legs and feet in-line and up to 15 cm apart", fists "against
  ... the lower waist or obliques"): legs straight under the hips, fists on the sides of the waist,
  elbows out to the sides and a little forward, chest lifted. The lats are made 1.25 times wider
  outward from their inner edge (`latWide` in `POSES`, a scale track on BoneLatL/R) and flared
  only 6°, so they stay joined to the torso and widen it into a V. Swinging them out 26° instead
  left each lat hanging free between arm and torso, and it read as a second pair of arms.
  Bodybuilding build only; every clip of that build carries the lat scale track so clips blend.
- "SideChest": the IFBB pose with the figure's left side as the near side ("the arm nearest the
  judges to a right-angle position, with the fist clenched and, with the other hand, will grasp the
  wrist. The leg nearest the judges will be bent at the knee and will rest on the toes"). Left
  forearm level across the front of the ribs, right fist at the left wrist, chest lifted and the
  upper body turned 16° toward the near side (`turn` in `POSES`), left knee bent 54° with the foot
  on its toes, right knee a little bent. The figure still faces +Z in the clip: turn the figure or
  the camera to show its left side. The fists overlap; there are no fingers to grip with.
  Bodybuilding build only.
- "SideTriceps": the IFBB pose with the figure's left side as the near side ("both arms behind his
  back, either linking his fingers or grasping the front arm by the wrist with his rear hand. The
  leg nearest the judges will be bent at the knee and the foot will rest flat on the floor. The leg
  farthest to the judges will be bent at the knee and the foot resting on the toes"). Left arm down
  and a little back with the elbow bent 46° so the fist sits behind the middle of the hips; the
  right arm reaches behind the back and its fist meets the left one (it reads as linked hands; with
  a straighter front arm the rear hand cannot reach). Left knee bent with the foot flat, right knee
  bent with the foot on its toes (`restPitch` in a pose's `lead`). Upper body turned 10° to the
  near side. Bodybuilding build only.
- "AbsAndThighs": the IFBB pose ("place both arms behind the head and ... one leg forward",
  "crunching the trunk slightly forward"). Elbows above the head and out, fists meeting behind the
  neck, trunk bent 13° forward, left leg about a foot length forward with both feet flat. Arms
  overhead need the "ArmpitL/R" part: the chest and lat swept up into the raised arm. It hangs on
  its own bone (child of Chest), is shaped for this pose's arm only, and its scale track shrinks it
  to nothing in every other clip (`armpit` in `POSES`; the part exists only in builds with such a
  pose). Without it the arms look perched on a flat-topped torso. The deltoid's cap also has its
  own bone (DeltL/R, same joint as the upper arm) that a pose can hold back with `deltFollow`;
  every pose leaves it at 1 today. Bodybuilding build only.
- "BackDoubleBiceps": the IFBB pose ("bend the arms and wrists as in the Front Double Biceps pose,
  and ... place one foot back, resting on the toes"). The front double biceps arms, lats flared, a
  slight lean back, the left foot a short step back on its toes with the knee bent 30°. The clip
  still faces +Z: turn the figure or the camera to show its back. Bodybuilding build only.
- "BackLatSpread": the IFBB pose ("hands on his waist with his elbows kept wide, with the legs and
  feet in-line and up to 15 cm apart"). The front lat spread arms, lats widened (latWide 1.15), and
  the right heel raised a little to show the opposite calf to BackDoubleBiceps (`lead.side: "right"`
  swaps the set-apart leg to the right). Faces +Z: show it from behind. Bodybuilding build only.

Blend with an AnimationMixer (both actions playing, weights k and 1 − k, `mixer.setTime(0)`), or
read the quaternions out of the clips and slerp per bone.

## Using it in a section: one thing to know
Set `frustumCulled = false` on the figure's meshes after loading:

    gltf.scene.traverse((o) => { if (o.isSkinnedMesh) o.frustumCulled = false; });

three.js works out a skinned mesh's bounding sphere once, in whatever pose the first drawn frame
has, and keeps it. In a close-up of a later pose, parts that have moved (hands, forearms) are then
wrongly culled and vanish. Seen in testing: Relaxed drawn first, then a close-up of the raised arm
in FrontDoubleBiceps lost its hand and forearm.

## Known weaknesses
- It is a mannequin made of merged ellipsoids, and reads as one: clean and deliberate, not
  anatomical. Muscles have no striations, insertions or tendons.
- Back: the weakest side. Traps are a kite, lats two plates, erectors two slim columns; rear
  deltoid heads, rhomboids and the "Christmas tree" are not modelled. Fine for a relaxed back view;
  a back double biceps or back lat spread will need more shapes there.
- No serratus, no separate shin muscle (tibialis), no adductor part (inner thigh is in LegL/R), no
  separate deltoid heads, quad heads or upper/lower chest. Add parts in `parts()` if a video has to
  point at them.
- Muscles do not change shape when flexed (no morph targets): the biceps is the same size relaxed
  and flexed. The lat "spread" is a turn of the whole lat about its lower end.
- Shoulder: with the arm overhead (beyond about 120° from the side) the deltoid and armpit will
  stretch badly. Tested range is arm at the side to slightly above level.
- Elbow and knee beyond about 120° of bend will pinch (plain linear skinning, no helper bones).
  Deep squats, a most-muscular crunch or a kneeling pose are untested.
- Wrist is narrow where the fist curls in; hands are fists only (no open hand, no fingers).
- Head is a plain egg; feet are sock shapes with no toes.
- Hip: fine for a stance up to roughly 15° out to the side; a side lunge or raised knee is
  untested and the glute/quad tops will show a step against the pelvis.
- The file holds one skin per part (39, all with the same 23 joints): that is how GLTFExporter
  writes parts that share a skeleton. Harmless, a little redundant.

- Two-piece bottoms (all women's builds, 2026-12-24): below the point of the V the cloth carries on as a gusset between
  the legs (`gusset` in the "twopiece" wear), so no skin shows under the V from the front or back.
