import * as THREE from 'three';

export interface RunnerRig {
  root: THREE.Group;
  pelvis: THREE.Group;
  bodyTilt: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  leftElbow: THREE.Group;
  rightArm: THREE.Group;
  rightElbow: THREE.Group;
  leftLeg: THREE.Group;
  leftKnee: THREE.Group;
  rightLeg: THREE.Group;
  rightKnee: THREE.Group;
  scarfSegs: THREE.Group[];
  coreMat: THREE.MeshStandardMaterial;
  visorMat: THREE.MeshStandardMaterial;
}

/**
 * Builds the bespoke articulated 3D Cyberpunk Runner modeled after the reference character:
 * - Slender athletic proportions (height ~1.72m, sole touches y=0 cleanly)
 * - Short layered silver-white bob haircut with cyan (left) & neon-pink (right) inner streaks
 * - Tan nose band-aid, dark expressive eyes, matte black lipstick
 * - Fitted off-shoulder indigo bomber jacket with flush pink-piped flared collar & cyan holo badge
 * - White cropped sweetheart camisole, exposed midriff, left-shoulder cyberware lines
 * - Articulated elbows & knees (`leftElbow`, `rightElbow`, `leftKnee`, `rightKnee`)
 * - Right-hand cyan LED fingerless glove & right-thigh hot-pink strap/holster
 * - Top-pivoted neon-pink straps anchored directly to left jacket hem & right sleeve strap
 * - Black zippered pants with hip cutouts & winged-collar combat boots with pink accents
 */
export function buildRunnerRig(
  shadowTex: THREE.CanvasTexture,
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[]
): RunnerRig {
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometriesToDispose.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materialsToDispose.push(m);
    return m;
  };

  const root = new THREE.Group();

  // Palette-matched PBR materials (distinct roughness contrast across cloth, skin, leather, metal)
  const skinMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf4d5c6,
      roughness: 0.64,
      metalness: 0.03,
    })
  );
  const hairMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe6ebf7,
      roughness: 0.44,
      metalness: 0.14,
    })
  );
  const hairShadowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xbac4de,
      roughness: 0.52,
      metalness: 0.1,
    })
  );
  const jacketMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x373482,
      roughness: 0.58,
      metalness: 0.16,
    })
  );
  const jacketDarkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1e3a,
      roughness: 0.72,
      metalness: 0.14,
    })
  );
  const collarMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x242458,
      roughness: 0.54,
      metalness: 0.2,
      side: THREE.DoubleSide,
    })
  );
  const camiMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf5f7fc,
      roughness: 0.68,
      metalness: 0.04,
    })
  );
  const pantsMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x141724,
      roughness: 0.64,
      metalness: 0.18,
    })
  );
  const bootMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0e1019,
      roughness: 0.42,
      metalness: 0.22,
    })
  );
  const metalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xa6b3d0,
      roughness: 0.24,
      metalness: 0.86,
    })
  );
  const darkInkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x10121b,
      roughness: 0.46,
      metalness: 0.08,
    })
  );
  const bandAidMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdeb792,
      roughness: 0.78,
      metalness: 0.02,
    })
  );
  const coreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xff4ad4,
      emissive: 0xe82dbb,
      emissiveIntensity: 1.15,
      roughness: 0.24,
      metalness: 0.32,
    })
  );
  const visorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x4beeff,
      emissive: 0x34d0e6,
      emissiveIntensity: 1.2,
      roughness: 0.2,
      metalness: 0.46,
    })
  );
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.62,
    })
  );

  // 1. Grounded contact shadow disc (stays flush on track while pelvis bobs)
  const shadowGeo = trackGeo(new THREE.CircleGeometry(0.76, 24));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.position.y = 0.025;
  root.add(shadowMesh);

  // 2. Pelvis Group (y = 0.88 so hip at -0.02 -> 0.86, thigh 0.38, shin+boot 0.48 => sole at y = 0.00!)
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0.88, 0);
  root.add(pelvis);

  const pelvisGeo = trackGeo(new THREE.CylinderGeometry(0.118, 0.136, 0.18, 16));
  pelvisGeo.scale(1.18, 1, 0.82);
  const pelvisMesh = new THREE.Mesh(pelvisGeo, pantsMat);
  pelvisMesh.position.y = 0.01;
  pelvisMesh.castShadow = true;
  pelvis.add(pelvisMesh);

  const beltGeo = trackGeo(new THREE.CylinderGeometry(0.126, 0.128, 0.058, 16));
  beltGeo.scale(1.18, 1, 0.84);
  const belt = new THREE.Mesh(beltGeo, jacketDarkMat);
  belt.position.y = 0.075;
  pelvis.add(belt);

  const buckleGeo = trackGeo(new THREE.BoxGeometry(0.064, 0.05, 0.028));
  const buckle = new THREE.Mesh(buckleGeo, metalMat);
  buckle.position.set(0, 0.075, -0.106);
  pelvis.add(buckle);

  const pouchGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.085, 0.055));
  const pouchL = new THREE.Mesh(pouchGeo, jacketDarkMat);
  pouchL.position.set(-0.11, 0.055, -0.072);
  const pouchR = new THREE.Mesh(pouchGeo, jacketDarkMat);
  pouchR.position.set(0.125, 0.055, 0.03);
  pelvis.add(pouchL, pouchR);

  // 3. Upper Body / Torso Pivot (child of pelvis, pivot at waist base y = 0.10 -> world y = 0.98)
  const bodyTilt = new THREE.Group();
  bodyTilt.position.set(0, 0.1, 0);
  pelvis.add(bodyTilt);

  // Slim exposed midriff waist
  const waistGeo = trackGeo(new THREE.CylinderGeometry(0.098, 0.112, 0.16, 16));
  waistGeo.scale(1.14, 1, 0.8);
  const waist = new THREE.Mesh(waistGeo, skinMat);
  waist.position.y = 0.065;
  waist.castShadow = true;
  bodyTilt.add(waist);

  // Cropped white camisole torso
  const torsoGeo = trackGeo(new THREE.CylinderGeometry(0.126, 0.102, 0.21, 16));
  torsoGeo.scale(1.16, 1, 0.82);
  const torso = new THREE.Mesh(torsoGeo, camiMat);
  torso.position.y = 0.22;
  torso.castShadow = true;
  bodyTilt.add(torso);

  const bustGeo = trackGeo(new THREE.SphereGeometry(0.074, 12, 10));
  bustGeo.scale(1.0, 0.92, 0.86);
  const bustL = new THREE.Mesh(bustGeo, camiMat);
  bustL.position.set(-0.055, 0.245, -0.07);
  const bustR = new THREE.Mesh(bustGeo, camiMat);
  bustR.position.set(0.055, 0.245, -0.07);
  bodyTilt.add(bustL, bustR);

  const camiStrapGeo = trackGeo(new THREE.BoxGeometry(0.016, 0.15, 0.11));
  const camiStrapL = new THREE.Mesh(camiStrapGeo, camiMat);
  camiStrapL.position.set(-0.072, 0.36, -0.012);
  const camiStrapR = new THREE.Mesh(camiStrapGeo, camiMat);
  camiStrapR.position.set(0.072, 0.36, -0.012);
  bodyTilt.add(camiStrapL, camiStrapR);

  // Bare upper chest & shoulders (exposed because bomber slips off-shoulder)
  const chestSkinGeo = trackGeo(new THREE.CylinderGeometry(0.105, 0.128, 0.13, 16));
  chestSkinGeo.scale(1.26, 1, 0.78);
  const chestSkin = new THREE.Mesh(chestSkinGeo, skinMat);
  chestSkin.position.y = 0.365;
  bodyTilt.add(chestSkin);

  // 4. Fitted Off-Shoulder Indigo Bomber Jacket (sleek contoured back + lapels + flush wide collar)
  const jacketBackGeo = trackGeo(
    new THREE.CylinderGeometry(0.175, 0.195, 0.34, 20, 1, false, -Math.PI * 0.65, Math.PI * 1.3)
  );
  jacketBackGeo.scale(1.12, 1, 0.86);
  const jacketBack = new THREE.Mesh(jacketBackGeo, jacketMat);
  jacketBack.position.set(0, 0.22, 0.025);
  jacketBack.castShadow = true;
  bodyTilt.add(jacketBack);

  // Subtle padded upper-back yoke (sleek silhouette, no bulbous balloon sphere)
  const jacketYokeGeo = trackGeo(new THREE.CapsuleGeometry(0.13, 0.16, 8, 14));
  jacketYokeGeo.rotateZ(Math.PI / 2);
  jacketYokeGeo.scale(1.0, 0.92, 0.78);
  const jacketYoke = new THREE.Mesh(jacketYokeGeo, jacketMat);
  jacketYoke.position.set(0, 0.30, 0.075);
  jacketYoke.castShadow = true;
  bodyTilt.add(jacketYoke);

  // Fitted dark ribbed bottom hem
  const jacketHemArc = Math.PI * 1.34;
  const jacketHemGeo = trackGeo(new THREE.TorusGeometry(0.184, 0.032, 8, 22, jacketHemArc));
  jacketHemGeo.rotateZ(-(jacketHemArc - Math.PI) * 0.5);
  jacketHemGeo.rotateX(Math.PI / 2);
  jacketHemGeo.scale(1.1, 1, 0.86);
  const jacketHem = new THREE.Mesh(jacketHemGeo, jacketDarkMat);
  jacketHem.position.set(0, 0.055, 0.025);
  bodyTilt.add(jacketHem);

  // Open front lapels + neon-pink inner piping + cyan holo badge
  const lapelGeo = trackGeo(new THREE.BoxGeometry(0.085, 0.32, 0.09));
  const lapelL = new THREE.Mesh(lapelGeo, jacketMat);
  lapelL.position.set(-0.145, 0.215, -0.075);
  lapelL.rotation.set(-0.06, 0.34, 0.08);
  const lapelR = new THREE.Mesh(lapelGeo, jacketMat);
  lapelR.position.set(0.145, 0.215, -0.075);
  lapelR.rotation.set(-0.06, -0.34, -0.08);
  bodyTilt.add(lapelL, lapelR);

  const lapelTrimGeo = trackGeo(new THREE.BoxGeometry(0.016, 0.3, 0.018));
  const trimL = new THREE.Mesh(lapelTrimGeo, coreMat);
  trimL.position.set(-0.108, 0.225, -0.118);
  trimL.rotation.set(-0.06, 0.24, 0.06);
  const trimR = new THREE.Mesh(lapelTrimGeo, coreMat);
  trimR.position.set(0.108, 0.225, -0.118);
  trimR.rotation.set(-0.06, -0.24, -0.06);
  bodyTilt.add(trimL, trimR);

  const holoBadgeGeo = trackGeo(new THREE.BoxGeometry(0.055, 0.07, 0.018));
  const holoBadge = new THREE.Mesh(holoBadgeGeo, visorMat);
  holoBadge.position.set(-0.175, 0.11, -0.095);
  holoBadge.rotation.y = 0.45;
  bodyTilt.add(holoBadge);

  const chevronGeo = trackGeo(new THREE.BoxGeometry(0.038, 0.014, 0.016));
  const chestChevron = new THREE.Mesh(chevronGeo, visorMat);
  chestChevron.position.set(0.145, 0.29, -0.116);
  chestChevron.rotation.z = -0.35;
  bodyTilt.add(chestChevron);

  // Seamless wide flared collar seated directly onto jacket shoulders (zero gap!)
  const collarArc = Math.PI * 1.38;
  const collarGeo = trackGeo(
    new THREE.CylinderGeometry(0.21, 0.178, 0.14, 20, 1, true, -collarArc * 0.5, collarArc)
  );
  collarGeo.scale(1.1, 1, 0.86);
  const collar = new THREE.Mesh(collarGeo, collarMat);
  collar.position.set(0, 0.405, 0.032);
  collar.rotation.x = 0.14;
  bodyTilt.add(collar);

  const collarRimGeo = trackGeo(new THREE.TorusGeometry(0.208, 0.014, 8, 22, collarArc));
  collarRimGeo.rotateZ(-(collarArc - Math.PI) * 0.5);
  collarRimGeo.rotateX(Math.PI / 2 + 0.14);
  collarRimGeo.scale(1.1, 1, 0.86);
  const collarRim = new THREE.Mesh(collarRimGeo, coreMat);
  collarRim.position.set(0, 0.472, 0.042);
  bodyTilt.add(collarRim);

  // Anchored Left Jacket Hem Strap (pivoted cleanly at top inside jacket hem!)
  const strapGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.22, 0.012));
  strapGeo.translate(0, -0.11, 0);
  const strapTipGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.03, 0.016));
  strapTipGeo.translate(0, -0.225, 0);

  const leftHemStrap = new THREE.Group();
  leftHemStrap.position.set(-0.185, 0.06, 0.075);
  leftHemStrap.add(new THREE.Mesh(strapGeo, coreMat), new THREE.Mesh(strapTipGeo, metalMat));
  bodyTilt.add(leftHemStrap);

  // 5. Neck, Head & Layered Silver-White Bob Haircut
  const neckGeo = trackGeo(new THREE.CylinderGeometry(0.046, 0.056, 0.11, 12));
  const neck = new THREE.Mesh(neckGeo, skinMat);
  neck.position.y = 0.46;
  bodyTilt.add(neck);

  const head = new THREE.Group();
  head.position.set(0, 0.51, 0);
  bodyTilt.add(head);

  const headGeo = trackGeo(new THREE.SphereGeometry(0.152, 22, 18));
  headGeo.scale(0.94, 1.04, 0.95);
  const headMesh = new THREE.Mesh(headGeo, skinMat);
  headMesh.position.set(0, 0.14, -0.008);
  headMesh.castShadow = true;
  head.add(headMesh);

  // Face features (-Z front)
  const eyeGeo = trackGeo(new THREE.BoxGeometry(0.042, 0.02, 0.014));
  const eyeL = new THREE.Mesh(eyeGeo, darkInkMat);
  eyeL.position.set(-0.052, 0.148, -0.142);
  eyeL.rotation.z = 0.08;
  const eyeR = new THREE.Mesh(eyeGeo, darkInkMat);
  eyeR.position.set(0.052, 0.148, -0.142);
  eyeR.rotation.z = -0.08;

  const bandAidGeo = trackGeo(new THREE.BoxGeometry(0.078, 0.022, 0.014));
  const bandAid = new THREE.Mesh(bandAidGeo, bandAidMat);
  bandAid.position.set(0, 0.125, -0.148);

  const lipGeo = trackGeo(new THREE.BoxGeometry(0.044, 0.015, 0.014));
  const lips = new THREE.Mesh(lipGeo, darkInkMat);
  lips.position.set(0, 0.068, -0.138);
  head.add(eyeL, eyeR, bandAid, lips);

  // Sleek Layered Silver-White Bob Haircut (flatter natural crown + layered rear hair strands + cheek locks)
  const hairCrownGeo = trackGeo(
    new THREE.SphereGeometry(0.162, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.56)
  );
  hairCrownGeo.scale(1.03, 0.9, 1.04);
  const hairCrown = new THREE.Mesh(hairCrownGeo, hairMat);
  hairCrown.position.set(0, 0.165, 0.004);
  head.add(hairCrown);

  // Tapered curved bob shell hugging back & sides of head cleanly
  const hairBackGeo = trackGeo(
    new THREE.CylinderGeometry(0.158, 0.174, 0.21, 20, 1, false, -Math.PI * 0.62, Math.PI * 1.24)
  );
  hairBackGeo.scale(1.03, 1, 0.92);
  const hairBack = new THREE.Mesh(hairBackGeo, hairMat);
  hairBack.position.set(0, 0.075, 0.012);
  hairBack.rotation.x = 0.05;
  hairBack.castShadow = true;
  head.add(hairBack);

  // Sculpted layered back hair locks so rear silhouette shows hair texture instead of a smooth dome
  const rearStrandGeo = trackGeo(new THREE.ConeGeometry(0.044, 0.23, 6));
  rearStrandGeo.rotateX(Math.PI);
  for (let i = -2; i <= 2; i++) {
    const angle = i * 0.42;
    const r = 0.156;
    const strand = new THREE.Mesh(rearStrandGeo, i % 2 === 0 ? hairShadowMat : hairMat);
    strand.position.set(Math.sin(angle) * r, 0.055 - Math.abs(i) * 0.008, Math.cos(angle) * r + 0.01);
    strand.rotation.y = angle;
    strand.rotation.x = 0.08;
    head.add(strand);
  }

  // Soft tucked bob nape under-layer
  const napeCapGeo = trackGeo(
    new THREE.CylinderGeometry(0.168, 0.118, 0.08, 18, 1, false, -Math.PI * 0.56, Math.PI * 1.12)
  );
  const napeCap = new THREE.Mesh(napeCapGeo, hairShadowMat);
  napeCap.position.set(0, -0.052, 0.018);
  head.add(napeCap);

  // Framing side cheek locks + subtle inner Cyan (left) & Pink (right) streaks visible from front & rear
  const sideLockGeo = trackGeo(new THREE.ConeGeometry(0.05, 0.25, 7));
  sideLockGeo.rotateX(Math.PI);
  const sideLockL = new THREE.Mesh(sideLockGeo, hairMat);
  sideLockL.position.set(-0.145, 0.055, -0.025);
  sideLockL.rotation.z = -0.14;
  const sideLockR = new THREE.Mesh(sideLockGeo, hairMat);
  sideLockR.position.set(0.145, 0.055, -0.025);
  sideLockR.rotation.z = 0.14;

  const streakGeo = trackGeo(new THREE.ConeGeometry(0.028, 0.22, 6));
  streakGeo.rotateX(Math.PI);
  const cyanStreakL = new THREE.Mesh(streakGeo, visorMat);
  cyanStreakL.position.set(-0.158, 0.025, 0.032);
  cyanStreakL.rotation.z = -0.16;
  const pinkStreakR = new THREE.Mesh(streakGeo, coreMat);
  pinkStreakR.position.set(0.158, 0.025, 0.032);
  pinkStreakR.rotation.z = 0.16;

  // Wispy forehead bangs
  const bangsGeo = trackGeo(new THREE.ConeGeometry(0.042, 0.11, 6));
  bangsGeo.rotateX(Math.PI);
  for (let b = -2; b <= 2; b++) {
    const bang = new THREE.Mesh(bangsGeo, b % 2 === 0 ? hairMat : hairShadowMat);
    bang.position.set(b * 0.038, 0.21, -0.135 + Math.abs(b) * 0.014);
    bang.rotation.x = -0.22;
    bang.rotation.z = -b * 0.09;
    head.add(bang);
  }
  head.add(sideLockL, sideLockR, cyanStreakL, pinkStreakR);

  // 6. Articulated Arms with Elbow Joints (`leftArm` -> `leftElbow`, `rightArm` -> `rightElbow`)
  const shoulderSkinGeo = trackGeo(new THREE.CapsuleGeometry(0.044, 0.1, 6, 10));
  const upperSleeveGeo = trackGeo(new THREE.CapsuleGeometry(0.082, 0.14, 8, 12));
  const lowerSleeveGeo = trackGeo(new THREE.CapsuleGeometry(0.074, 0.13, 8, 12));
  const cuffGeo = trackGeo(new THREE.CylinderGeometry(0.052, 0.056, 0.055, 12));
  const handGeo = trackGeo(new THREE.SphereGeometry(0.046, 10, 10));

  // Left Arm (-X)
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.205, 0.365, 0.01);
  const lUpperSkin = new THREE.Mesh(shoulderSkinGeo, skinMat);
  lUpperSkin.position.set(-0.02, -0.05, 0);
  lUpperSkin.rotation.z = -0.16;
  const lCyber = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.046, 0.006, 6, 14)),
    jacketDarkMat
  );
  lCyber.rotation.x = Math.PI / 2;
  lCyber.position.set(-0.02, -0.045, 0);

  const lUpperSleeve = new THREE.Mesh(upperSleeveGeo, jacketMat);
  lUpperSleeve.position.set(-0.052, -0.175, 0.008);
  lUpperSleeve.rotation.z = -0.1;
  lUpperSleeve.castShadow = true;

  const leftElbow = new THREE.Group();
  leftElbow.position.set(-0.065, -0.26, 0.01);
  const lLowerSleeve = new THREE.Mesh(lowerSleeveGeo, jacketMat);
  lLowerSleeve.position.set(0, -0.085, 0);
  lLowerSleeve.castShadow = true;
  const lCuff = new THREE.Mesh(cuffGeo, jacketDarkMat);
  lCuff.position.set(0, -0.18, 0);
  const lHand = new THREE.Mesh(handGeo, skinMat);
  lHand.position.set(0, -0.23, -0.005);
  leftElbow.add(lLowerSleeve, lCuff, lHand);

  leftArm.add(lUpperSkin, lCyber, lUpperSleeve, leftElbow);
  bodyTilt.add(leftArm);

  // Right Arm (+X) with magenta sleeve strap, anchored hanging strap, & cyan LED glove
  const rightArm = new THREE.Group();
  rightArm.position.set(0.205, 0.365, 0.01);
  const rUpperSkin = new THREE.Mesh(shoulderSkinGeo, skinMat);
  rUpperSkin.position.set(0.02, -0.05, 0);
  rUpperSkin.rotation.z = 0.16;

  const rUpperSleeve = new THREE.Mesh(upperSleeveGeo, jacketMat);
  rUpperSleeve.position.set(0.052, -0.175, 0.008);
  rUpperSleeve.rotation.z = 0.1;
  rUpperSleeve.castShadow = true;

  const rArmStrap = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.084, 0.013, 8, 16)),
    coreMat
  );
  rArmStrap.rotation.x = Math.PI / 2;
  rArmStrap.position.set(0.052, -0.17, 0.008);

  // Anchored Right Sleeve Hanging Strap (pivoted directly on the magenta sleeve ring!)
  const rightCuffStrap = new THREE.Group();
  rightCuffStrap.position.set(0.118, -0.17, 0.038);
  rightCuffStrap.add(new THREE.Mesh(strapGeo, coreMat), new THREE.Mesh(strapTipGeo, metalMat));

  const rightElbow = new THREE.Group();
  rightElbow.position.set(0.065, -0.26, 0.01);
  const rLowerSleeve = new THREE.Mesh(lowerSleeveGeo, jacketMat);
  rLowerSleeve.position.set(0, -0.085, 0);
  rLowerSleeve.castShadow = true;
  const rCuff = new THREE.Mesh(cuffGeo, jacketDarkMat);
  rCuff.position.set(0, -0.18, 0);
  const rGlove = new THREE.Mesh(handGeo, jacketMat);
  rGlove.position.set(0, -0.23, -0.005);
  const rGloveLed = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.042, 0.042, 0.02)), visorMat);
  rGloveLed.position.set(0.026, -0.228, -0.02);
  rightElbow.add(rLowerSleeve, rCuff, rGlove, rGloveLed);

  rightArm.add(rUpperSkin, rUpperSleeve, rArmStrap, rightCuffStrap, rightElbow);
  bodyTilt.add(rightArm);

  // 7. Articulated Legs with Knee Pivots (`leftLeg` -> `leftKnee`, `rightLeg` -> `rightKnee`)
  // Exact vertical stack from pelvis (0.88): hip at -0.02 (0.86), knee at -0.38 (0.48), sole at -0.48 (0.00)
  const hipSkinGeo = trackGeo(new THREE.SphereGeometry(0.062, 10, 8));
  const thighGeo = trackGeo(new THREE.CapsuleGeometry(0.068, 0.25, 6, 12));
  const kneePadGeo = trackGeo(new THREE.BoxGeometry(0.084, 0.086, 0.048));
  const zipperGeo = trackGeo(new THREE.BoxGeometry(0.014, 0.31, 0.014));
  const shinGeo = trackGeo(new THREE.CapsuleGeometry(0.054, 0.2, 6, 12));
  const bootShaftGeo = trackGeo(new THREE.CylinderGeometry(0.068, 0.065, 0.2, 12));
  const bootFootGeo = trackGeo(new THREE.BoxGeometry(0.118, 0.095, 0.23));
  const bootWingGeo = trackGeo(new THREE.BoxGeometry(0.024, 0.11, 0.062));
  const bootPinkAccentGeo = trackGeo(new THREE.BoxGeometry(0.018, 0.056, 0.1));
  const bootLipGeo = trackGeo(new THREE.BoxGeometry(0.038, 0.035, 0.022));

  const buildShinAndBoot = () => {
    const knee = new THREE.Group();
    knee.position.set(0, -0.38, 0);

    const shin = new THREE.Mesh(shinGeo, pantsMat);
    shin.position.y = -0.13;
    shin.castShadow = true;

    const lowerZip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.012, 0.14, 0.012)), metalMat);
    lowerZip.position.set(0, -0.13, -0.055);

    const shaft = new THREE.Mesh(bootShaftGeo, bootMat);
    shaft.position.set(0, -0.3, 0);
    shaft.castShadow = true;

    // Boot foot: center y = -0.4325, height = 0.095 => bottom sole strictly at -0.48!
    const foot = new THREE.Mesh(bootFootGeo, bootMat);
    foot.position.set(0, -0.4325, -0.042);
    foot.castShadow = true;

    const wingL = new THREE.Mesh(bootWingGeo, bootMat);
    wingL.position.set(-0.064, -0.22, 0.022);
    wingL.rotation.set(0.32, 0, 0.36);
    const wingR = new THREE.Mesh(bootWingGeo, bootMat);
    wingR.position.set(0.064, -0.22, 0.022);
    wingR.rotation.set(0.32, 0, -0.36);

    const pinkL = new THREE.Mesh(bootPinkAccentGeo, coreMat);
    pinkL.position.set(-0.06, -0.405, -0.016);
    const pinkR = new THREE.Mesh(bootPinkAccentGeo, coreMat);
    pinkR.position.set(0.06, -0.405, -0.016);
    const topLip = new THREE.Mesh(bootLipGeo, coreMat);
    topLip.position.set(0, -0.21, -0.068);

    knee.add(shin, lowerZip, shaft, foot, wingL, wingR, pinkL, pinkR, topLip);
    return knee;
  };

  // Left Leg (-X)
  const leftLeg = new THREE.Group();
  leftLeg.position.set(-0.096, -0.02, 0);
  const lHipPeek = new THREE.Mesh(hipSkinGeo, skinMat);
  lHipPeek.position.set(-0.016, -0.04, 0);
  const lThigh = new THREE.Mesh(thighGeo, pantsMat);
  lThigh.position.y = -0.185;
  lThigh.castShadow = true;
  const lKneePad = new THREE.Mesh(kneePadGeo, jacketDarkMat);
  lKneePad.position.set(0, -0.36, -0.056);
  const lZip = new THREE.Mesh(zipperGeo, metalMat);
  lZip.position.set(0, -0.2, -0.068);
  const leftKnee = buildShinAndBoot();
  leftLeg.add(lHipPeek, lThigh, lKneePad, lZip, leftKnee);
  pelvis.add(leftLeg);

  // Right Leg (+X) with hot-pink thigh strap + holster
  const rightLeg = new THREE.Group();
  rightLeg.position.set(0.096, -0.02, 0);
  const rHipPeek = new THREE.Mesh(hipSkinGeo, skinMat);
  rHipPeek.position.set(0.016, -0.04, 0);
  const rThigh = new THREE.Mesh(thighGeo, pantsMat);
  rThigh.position.y = -0.185;
  rThigh.castShadow = true;
  const rKneePad = new THREE.Mesh(kneePadGeo, jacketDarkMat);
  rKneePad.position.set(0, -0.36, -0.056);
  const rZip = new THREE.Mesh(zipperGeo, metalMat);
  rZip.position.set(0, -0.2, -0.068);

  const thighStrapGeo = trackGeo(new THREE.TorusGeometry(0.072, 0.014, 8, 16));
  thighStrapGeo.rotateX(Math.PI / 2);
  const thighStrap = new THREE.Mesh(thighStrapGeo, coreMat);
  thighStrap.position.set(0, -0.125, 0);
  const holster = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.036, 0.11, 0.064)), coreMat);
  holster.position.set(0.072, -0.15, 0.008);

  const rightKnee = buildShinAndBoot();
  rightLeg.add(rHipPeek, rThigh, rKneePad, rZip, thighStrap, holster, rightKnee);
  pelvis.add(rightLeg);

  return {
    root,
    pelvis,
    bodyTilt,
    head,
    leftArm,
    leftElbow,
    rightArm,
    rightElbow,
    leftLeg,
    leftKnee,
    rightLeg,
    rightKnee,
    scarfSegs: [leftHemStrap, rightCuffStrap],
    coreMat,
    visorMat,
  };
}
