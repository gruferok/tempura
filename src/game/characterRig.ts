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
  hairSegs: THREE.Group[];
  leapWings: THREE.Group;
  shadowMesh: THREE.Mesh;
  coreMat: THREE.MeshStandardMaterial;
  visorMat: THREE.MeshStandardMaterial;
  wingMat: THREE.MeshBasicMaterial;
}

/**
 * Builds a sleek, well-proportioned athletic Cyber-Parkour Runner rig (`THREE.Group`)
 * with articulated shoulders/elbows, hips/knees, flowing twin scarf ribbons,
 * trailing hair/ponytail, glowing dorsal spine core, cyber-headphones, and
 * deployable Leap-of-Faith energy wings.
 *
 * Standing boot soles sit strictly at y = 0.00 in root local space.
 * Local -Z is forward, +Y is up, +X is right.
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

  // Calibrated PBR Material Palette (varied roughness >= 0.25 between adjacent parts)
  const suitDarkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x161d31,
      roughness: 0.72,
      metalness: 0.14,
    })
  );
  const jacketMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x263b6e,
      roughness: 0.56,
      metalness: 0.22,
    })
  );
  const jacketTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf1f5ff,
      roughness: 0.42,
      metalness: 0.15,
    })
  );
  const skinMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf6cbb2,
      roughness: 0.68,
      metalness: 0.02,
    })
  );
  const hairMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1e2948,
      roughness: 0.48,
      metalness: 0.26,
    })
  );
  const bootMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x101420,
      roughness: 0.36,
      metalness: 0.28,
    })
  );
  const metalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb8c7e0,
      roughness: 0.22,
      metalness: 0.88,
    })
  );
  const coreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x51ded1,
      emissive: 0x3ad2c5,
      emissiveIntensity: 1.45,
      roughness: 0.22,
      metalness: 0.35,
    })
  );
  const visorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xff5ec4,
      emissive: 0xe63ea9,
      emissiveIntensity: 1.4,
      roughness: 0.18,
      metalness: 0.45,
    })
  );
  const scarfMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x51ded1,
      emissive: 0x269e94,
      emissiveIntensity: 0.9,
      roughness: 0.48,
      metalness: 0.15,
      side: THREE.DoubleSide,
    })
  );
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.65,
    })
  );
  const wingMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x7ef9ed,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    })
  );

  // 1. Grounded Contact Shadow Disc (stays at track surface y = 0.025)
  const shadowGeo = trackGeo(new THREE.CircleGeometry(0.82, 24));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.position.y = 0.025;
  root.add(shadowMesh);

  // 2. Pelvis Group (y = 0.88 -> hip -0.02 (0.86) -> thigh 0.38 -> knee -0.38 -> boot sole -0.48 => y = 0.00!)
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0.88, 0);
  root.add(pelvis);

  const pelvisGeo = trackGeo(new THREE.CapsuleGeometry(0.115, 0.08, 8, 14));
  pelvisGeo.scale(1.18, 1.0, 0.85);
  const pelvisMesh = new THREE.Mesh(pelvisGeo, suitDarkMat);
  pelvisMesh.position.y = 0.02;
  pelvisMesh.castShadow = true;
  pelvis.add(pelvisMesh);

  const beltGeo = trackGeo(new THREE.CylinderGeometry(0.132, 0.136, 0.055, 16));
  beltGeo.scale(1.18, 1, 0.86);
  const belt = new THREE.Mesh(beltGeo, bootMat);
  belt.position.y = 0.075;
  pelvis.add(belt);

  const buckle = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.068, 0.044, 0.026)), coreMat);
  buckle.position.set(0, 0.075, -0.114);
  pelvis.add(buckle);

  const pouchGeo = trackGeo(new THREE.BoxGeometry(0.065, 0.085, 0.052));
  const pouchL = new THREE.Mesh(pouchGeo, jacketMat);
  pouchL.position.set(-0.145, 0.045, 0.01);
  const pouchR = new THREE.Mesh(pouchGeo, jacketMat);
  pouchR.position.set(0.145, 0.045, 0.01);
  pelvis.add(pouchL, pouchR);

  // Rear jacket tail-flap (anchors cleanly to back of pelvis)
  const tailGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.18, 0.032));
  const tailFlap = new THREE.Mesh(tailGeo, jacketMat);
  tailFlap.position.set(0, -0.01, 0.11);
  tailFlap.rotation.x = 0.18;
  pelvis.add(tailFlap);

  // 3. Sculpted Upper Body / Athletic Torso (`bodyTilt`)
  const bodyTilt = new THREE.Group();
  bodyTilt.position.set(0, 0.1, 0);
  pelvis.add(bodyTilt);

  // Slim athletic waist + tapered chest via LatheGeometry for smooth silhouette
  const torsoProfile = [
    new THREE.Vector2(0.098, 0.0),
    new THREE.Vector2(0.108, 0.1),
    new THREE.Vector2(0.148, 0.28),
    new THREE.Vector2(0.156, 0.37),
    new THREE.Vector2(0.115, 0.42),
    new THREE.Vector2(0.052, 0.44),
  ];
  const chestGeo = trackGeo(new THREE.LatheGeometry(torsoProfile, 18));
  chestGeo.scale(1.16, 1.0, 0.78);
  const chestMesh = new THREE.Mesh(chestGeo, jacketMat);
  chestMesh.castShadow = true;
  bodyTilt.add(chestMesh);

  // Crisp inner white athletic undershirt V-front + glowing chest crest
  const innerChestGeo = trackGeo(new THREE.CylinderGeometry(0.115, 0.095, 0.33, 14));
  innerChestGeo.scale(0.92, 1, 0.72);
  const innerChest = new THREE.Mesh(innerChestGeo, jacketTrimMat);
  innerChest.position.set(0, 0.22, -0.038);
  const chestCrest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.065, 0.022, 0.022)), coreMat);
  chestCrest.position.set(0, 0.31, -0.12);
  const zipLine = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.24, 0.018)), metalMat);
  zipLine.position.set(0, 0.17, -0.112);
  bodyTilt.add(innerChest, chestCrest, zipLine);

  // High athletic bomber collar
  const collarArc = Math.PI * 1.45;
  const collarGeo = trackGeo(new THREE.TorusGeometry(0.108, 0.028, 8, 18, collarArc));
  collarGeo.rotateZ(-(collarArc - Math.PI) * 0.5);
  collarGeo.rotateX(Math.PI / 2);
  const collar = new THREE.Mesh(collarGeo, suitDarkMat);
  collar.position.set(0, 0.425, 0.01);
  bodyTilt.add(collar);

  // Glowing Dorsal Energy Spine (hero focal detail seen from behind in 3rd-person chase cam!)
  const spineTrack = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.048, 0.33, 0.026)),
    suitDarkMat
  );
  spineTrack.position.set(0, 0.23, 0.118);
  const spineCore = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.022, 0.29, 0.028)),
    coreMat
  );
  spineCore.position.set(0, 0.23, 0.126);
  const shoulderWingL = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.09, 0.028, 0.022)),
    visorMat
  );
  shoulderWingL.position.set(-0.078, 0.34, 0.115);
  shoulderWingL.rotation.z = 0.35;
  const shoulderWingR = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.09, 0.028, 0.022)),
    visorMat
  );
  shoulderWingR.position.set(0.078, 0.34, 0.115);
  shoulderWingR.rotation.z = -0.35;
  bodyTilt.add(spineTrack, spineCore, shoulderWingL, shoulderWingR);

  // Twin Flowing Energy Scarf Ribbons (anchored at collar, trailing smoothly in wind)
  const scarfSegs: THREE.Group[] = [];
  const scarfGeo1 = trackGeo(new THREE.BoxGeometry(0.068, 0.018, 0.36));
  scarfGeo1.translate(0, 0, 0.18);
  const scarfGeo2 = trackGeo(new THREE.BoxGeometry(0.052, 0.014, 0.32));
  scarfGeo2.translate(0, 0, 0.16);

  for (let s = 0; s < 2; s++) {
    const base = new THREE.Group();
    base.position.set(s === 0 ? -0.075 : 0.075, 0.41, 0.09);
    const seg1 = new THREE.Mesh(scarfGeo1, s === 0 ? scarfMat : visorMat);
    const tipGroup = new THREE.Group();
    tipGroup.position.set(0, 0, 0.34);
    tipGroup.add(new THREE.Mesh(scarfGeo2, s === 0 ? scarfMat : visorMat));
    base.add(seg1, tipGroup);
    bodyTilt.add(base);
    scarfSegs.push(base);
  }

  // Deployable Leap of Faith Energy Wings (hidden during normal sprint, unfurls on long Hold!)
  const leapWings = new THREE.Group();
  leapWings.position.set(0, 0.28, 0.13);
  leapWings.visible = false;
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0);
  wingShape.quadraticCurveTo(0.45, 0.34, 1.35, 0.42);
  wingShape.quadraticCurveTo(0.95, 0.02, 0.55, -0.22);
  wingShape.closePath();
  const wingGeo = trackGeo(new THREE.ShapeGeometry(wingShape, 8));
  const wingL = new THREE.Mesh(wingGeo, wingMat);
  wingL.scale.x = -1;
  wingL.position.set(-0.08, 0, 0);
  wingL.rotation.y = -0.28;
  const wingR = new THREE.Mesh(wingGeo, wingMat);
  wingR.position.set(0.08, 0, 0);
  wingR.rotation.y = 0.28;
  const haloGeo = trackGeo(new THREE.TorusGeometry(0.48, 0.018, 8, 32));
  const haloMesh = new THREE.Mesh(haloGeo, wingMat);
  haloMesh.position.set(0, 0.08, 0.04);
  leapWings.add(wingL, wingR, haloMesh);
  bodyTilt.add(leapWings);

  // 4. Sculpted Head, Cyber-Visor, Headphones & Articulated Ponytail
  const head = new THREE.Group();
  head.position.set(0, 0.455, -0.01);
  bodyTilt.add(head);

  const neck = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.045, 0.052, 0.08, 12)), skinMat);
  neck.position.y = 0.02;
  head.add(neck);

  const cranium = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.138, 16, 14)), skinMat);
  cranium.position.y = 0.16;
  cranium.scale.set(0.94, 1.06, 0.98);
  cranium.castShadow = true;
  head.add(cranium);

  // Sleek glowing cyber-visor across eyes
  const visorGeo = trackGeo(
    new THREE.CylinderGeometry(0.14, 0.138, 0.054, 16, 1, true, Math.PI * 0.68, Math.PI * 0.64)
  );
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 0.165, -0.012);
  head.add(visor);

  // Cyber-Headphones with glowing rings
  const bandGeo = trackGeo(new THREE.TorusGeometry(0.15, 0.018, 8, 22, Math.PI * 1.06));
  const headphoneBand = new THREE.Mesh(bandGeo, metalMat);
  headphoneBand.position.set(0, 0.165, 0.005);
  headphoneBand.rotation.z = -Math.PI * 0.03;
  const earCupGeo = trackGeo(new THREE.CylinderGeometry(0.052, 0.052, 0.034, 14));
  earCupGeo.rotateZ(Math.PI / 2);
  const earRingGeo = trackGeo(new THREE.TorusGeometry(0.042, 0.008, 8, 16));
  earRingGeo.rotateY(Math.PI / 2);
  const earL = new THREE.Mesh(earCupGeo, bootMat);
  earL.position.set(-0.145, 0.155, 0.005);
  const earRingL = new THREE.Mesh(earRingGeo, coreMat);
  earRingL.position.set(-0.164, 0.155, 0.005);
  const earR = new THREE.Mesh(earCupGeo, bootMat);
  earR.position.set(0.145, 0.155, 0.005);
  const earRingR = new THREE.Mesh(earRingGeo, coreMat);
  earRingR.position.set(0.164, 0.155, 0.005);
  head.add(headphoneBand, earL, earRingL, earR, earRingR);

  // Hair cap + swept spikes
  const hairCap = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.146, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62)),
    hairMat
  );
  hairCap.position.set(0, 0.175, 0.01);
  hairCap.rotation.x = 0.2;
  head.add(hairCap);

  // Articulated Dynamic Ponytail (`hairSegs`)
  const hairSegs: THREE.Group[] = [];
  const tailBase = new THREE.Group();
  tailBase.position.set(0, 0.21, 0.14);
  const pony1Geo = trackGeo(new THREE.ConeGeometry(0.058, 0.26, 8));
  pony1Geo.rotateX(Math.PI * 0.5);
  pony1Geo.translate(0, 0, 0.12);
  const pony1 = new THREE.Mesh(pony1Geo, hairMat);
  const ponyTip = new THREE.Group();
  ponyTip.position.set(0, 0, 0.22);
  const pony2Geo = trackGeo(new THREE.ConeGeometry(0.042, 0.24, 8));
  pony2Geo.rotateX(Math.PI * 0.5);
  pony2Geo.translate(0, 0, 0.11);
  ponyTip.add(new THREE.Mesh(pony2Geo, coreMat));
  tailBase.add(pony1, ponyTip);
  head.add(tailBase);
  hairSegs.push(tailBase, ponyTip);

  // 5. Articulated Arms (`leftArm` -> `leftElbow`, `rightArm` -> `rightElbow`)
  const shoulderGeo = trackGeo(new THREE.SphereGeometry(0.068, 12, 10));
  const upperArmGeo = trackGeo(new THREE.CapsuleGeometry(0.054, 0.18, 6, 10));
  const forearmGeo = trackGeo(new THREE.CapsuleGeometry(0.046, 0.17, 6, 10));
  const cuffGeo = trackGeo(new THREE.CylinderGeometry(0.052, 0.052, 0.04, 12));
  const gloveGeo = trackGeo(new THREE.SphereGeometry(0.048, 10, 10));

  const buildArm = (side: -1 | 1) => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.215, 0.37, 0);

    const shoulder = new THREE.Mesh(shoulderGeo, jacketMat);
    shoulder.castShadow = true;
    const shoulderTrim = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(0.064, 0.009, 6, 14)),
      coreMat
    );
    shoulderTrim.rotation.x = Math.PI / 2;
    shoulderTrim.position.y = -0.02;

    const upperArm = new THREE.Mesh(upperArmGeo, jacketMat);
    upperArm.position.y = -0.14;
    upperArm.castShadow = true;

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.26, 0);

    const forearm = new THREE.Mesh(forearmGeo, skinMat);
    forearm.position.y = -0.11;
    forearm.castShadow = true;

    const cuff = new THREE.Mesh(cuffGeo, suitDarkMat);
    cuff.position.y = -0.2;

    const glove = new THREE.Mesh(gloveGeo, bootMat);
    glove.position.y = -0.245;

    const knuckle = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.044, 0.025, 0.03)),
      side === 1 ? coreMat : visorMat
    );
    knuckle.position.set(side * 0.024, -0.245, -0.022);

    elbow.add(forearm, cuff, glove, knuckle);
    arm.add(shoulder, shoulderTrim, upperArm, elbow);
    bodyTilt.add(arm);
    return { arm, elbow };
  };

  const { arm: leftArm, elbow: leftElbow } = buildArm(-1);
  const { arm: rightArm, elbow: rightElbow } = buildArm(1);

  // 6. Articulated Legs & Parkour Sneakers (`leftLeg` -> `leftKnee`, `rightLeg` -> `rightKnee`)
  // Vertical stack from pelvis (0.88): hip -0.02 (0.86) -> knee -0.38 (0.48) -> sole -0.48 (0.00)
  const thighGeo = trackGeo(new THREE.CapsuleGeometry(0.068, 0.25, 6, 12));
  const kneePadGeo = trackGeo(new THREE.BoxGeometry(0.088, 0.082, 0.05));
  const shinGeo = trackGeo(new THREE.CapsuleGeometry(0.054, 0.2, 6, 12));
  const sneakerUpperGeo = trackGeo(new THREE.CylinderGeometry(0.068, 0.072, 0.16, 12));
  const sneakerSoleGeo = trackGeo(new THREE.BoxGeometry(0.118, 0.068, 0.235));
  const sneakerGlowGeo = trackGeo(new THREE.BoxGeometry(0.124, 0.022, 0.238));
  const heelWingGeo = trackGeo(new THREE.BoxGeometry(0.026, 0.095, 0.06));

  const buildLeg = (side: -1 | 1) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.1, -0.02, 0);

    const thigh = new THREE.Mesh(thighGeo, suitDarkMat);
    thigh.position.y = -0.185;
    thigh.castShadow = true;

    const thighStripe = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.02, 0.24, 0.03)),
      coreMat
    );
    thighStripe.position.set(side * 0.064, -0.185, 0);

    const kneePad = new THREE.Mesh(kneePadGeo, jacketMat);
    kneePad.position.set(0, -0.365, -0.052);

    const knee = new THREE.Group();
    knee.position.set(0, -0.38, 0);

    const shin = new THREE.Mesh(shinGeo, suitDarkMat);
    shin.position.y = -0.135;
    shin.castShadow = true;

    const upper = new THREE.Mesh(sneakerUpperGeo, bootMat);
    upper.position.set(0, -0.32, -0.01);
    upper.castShadow = true;

    // Sneaker sole: center y = -0.446, height = 0.068 -> bottom strictly at -0.48!
    const sole = new THREE.Mesh(sneakerSoleGeo, jacketTrimMat);
    sole.position.set(0, -0.446, -0.044);
    sole.castShadow = true;

    const soleGlow = new THREE.Mesh(sneakerGlowGeo, side === -1 ? coreMat : visorMat);
    soleGlow.position.set(0, -0.425, -0.044);

    const wingL = new THREE.Mesh(heelWingGeo, jacketMat);
    wingL.position.set(-0.064, -0.25, 0.028);
    wingL.rotation.set(0.32, 0, 0.28);

    const wingR = new THREE.Mesh(heelWingGeo, jacketMat);
    wingR.position.set(0.064, -0.25, 0.028);
    wingR.rotation.set(0.32, 0, -0.28);

    const toeAccent = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.088, 0.032, 0.04)),
      side === -1 ? coreMat : visorMat
    );
    toeAccent.position.set(0, -0.395, -0.145);

    knee.add(shin, upper, sole, soleGlow, wingL, wingR, toeAccent);
    leg.add(thigh, thighStripe, kneePad, knee);
    pelvis.add(leg);
    return { leg, knee };
  };

  const { leg: leftLeg, knee: leftKnee } = buildLeg(-1);
  const { leg: rightLeg, knee: rightKnee } = buildLeg(1);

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
    scarfSegs,
    hairSegs,
    leapWings,
    shadowMesh,
    coreMat,
    visorMat,
    wingMat,
  };
}
