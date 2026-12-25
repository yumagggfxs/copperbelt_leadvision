import * as THREE from 'three';

export function createMissionsSystem({
  scene,
  step = 76,
  halfRoad = 9,
  trafficCars = [],
  charactersManager = null,
  onHudUpdate,
  onMissionEvent
}) {
  const root = new THREE.Group();
  scene.add(root);

  const missionDefs = [
    { id: 'pickup', title: 'Prise en charge', reward: 250, duration: 75, kind: 'pickup' },
    { id: 'delivery', title: 'Livraison express', reward: 400, duration: 90, kind: 'delivery' },
    { id: 'escort', title: 'Escorte urbaine', reward: 550, duration: 110, kind: 'escort' }
  ];

  const sidewalkOffset = halfRoad + 2.5;

  let missionIndex = 0;
  let activeMission = null;
  let completedCount = 0;
  let score = 0;
  let elapsedInMission = 0;
  let targetActor = null;
  let passengerOnBoard = false;

  const markerGeo = new THREE.RingGeometry(2.6, 3.4, 32);
  const markerMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85
  });
  const markerMesh = new THREE.Mesh(markerGeo, markerMat);
  markerMesh.rotation.x = -Math.PI / 2;
  markerMesh.position.y = 0.08;
  root.add(markerMesh);

  function pickSidewalkPoint(playerX, playerZ, minDist = 65, maxDist = 170) {
    const angle = Math.random() * Math.PI * 2;
    const dist = minDist + Math.random() * (maxDist - minDist);
    const rawX = playerX + Math.cos(angle) * dist;
    const rawZ = playerZ + Math.sin(angle) * dist;
    const axisX = Math.round(rawX / step) * step;
    const axisZ = Math.round(rawZ / step) * step;
    const horiz = Math.random() < 0.5;
    const side = Math.random() < 0.5 ? 1 : -1;
    const axis = horiz ? axisZ : axisX;

    return {
      x: horiz ? rawX : axis + side * sidewalkOffset,
      z: horiz ? axis + side * sidewalkOffset : rawZ,
      horiz,
      side,
      axis
    };
  }

  function restoreActorSpeed(actor) {
    if (!actor) return;
    const baseSpeed =
      actor.activity === 'wait' ? 0.35 :
      actor.activity === 'jog' ? 3.5 :
      actor.activity === 'patrol' ? 2.15 : 1.75;
    actor.speed = baseSpeed * (actor.style?.stride || 1);
  }

  function releaseTargetActor() {
    if (targetActor) {
      targetActor.wrapper.visible = true;
      targetActor.missionLocked = false;
      targetActor.panicTimer = 0;
      targetActor.vx = 0;
      targetActor.vz = 0;
      restoreActorSpeed(targetActor);
      targetActor = null;
    }
    passengerOnBoard = false;
  }

  function bindActorToPoint(spot, playerX, playerZ) {
    releaseTargetActor();
    const actors = charactersManager?.getActors?.() || [];
    if (!actors.length) return;

    const candidates = actors.filter(
      (a) => !a.missionLocked && Math.hypot(a.x - playerX, a.z - playerZ) > 25
    );
    const actor = candidates[missionIndex % candidates.length] || actors[0];
    if (!actor) return;

    targetActor = actor;
    actor.missionLocked = true;
    actor.horiz = spot.horiz;
    actor.side = spot.side;
    actor.axis = spot.axis;
    actor.x = spot.x;
    actor.z = spot.z;
    actor.vx = 0;
    actor.vz = 0;
    actor.panicTimer = 0;
    actor.speed = 0;
    actor.wrapper.visible = true;
    actor.wrapper.position.set(spot.x, actor.groundY || 0, spot.z);
  }

  function startMission(playerX, playerZ) {
    const def = missionDefs[missionIndex % missionDefs.length];
    const spot = pickSidewalkPoint(playerX, playerZ, 65, 165);

    activeMission = {
      ...def,
      targetX: spot.x,
      targetZ: spot.z,
      phase: def.kind === 'pickup' ? 'to_client' : 'to_target'
    };
    elapsedInMission = 0;

    bindActorToPoint(spot, playerX, playerZ);
    markerMesh.position.set(spot.x, 0.08, spot.z);
    markerMat.color.setHex(activeMission.phase === 'to_client' ? 0xf59e0b : 0x22c55e);
  }

  function emitHud() {
    if (!onHudUpdate || !activeMission) return;
    const remaining = Math.max(0, Math.ceil(activeMission.duration - elapsedInMission));
    const suffix =
      activeMission.kind === 'pickup'
        ? passengerOnBoard
          ? 'Dépose'
          : 'Client'
        : 'Zone';

    onHudUpdate({
      mission: `${activeMission.title} (${suffix})`,
      timer: remaining,
      score,
      completed: completedCount
    });
  }

  function update(dt, _nowMs, playerState) {
    if (!activeMission) startMission(playerState.x, playerState.z);

    // Si characters.js a fini de charger après le 1er tick, on lie le PNJ cible
    if (!targetActor && !passengerOnBoard && charactersManager?.getActors?.()?.length) {
      const horiz = Math.random() < 0.5;
      const axis = horiz
        ? Math.round(activeMission.targetZ / step) * step
        : Math.round(activeMission.targetX / step) * step;
      const side = (horiz ? activeMission.targetZ - axis : activeMission.targetX - axis) >= 0 ? 1 : -1;

      bindActorToPoint(
        {
          x: activeMission.targetX,
          z: activeMission.targetZ,
          horiz,
          side,
          axis
        },
        playerState.x,
        playerState.z
      );
    }

    elapsedInMission += dt;
    markerMesh.rotation.z += dt * 1.4;

    if (targetActor && !passengerOnBoard) {
      targetActor.speed = 0;
      targetActor.yaw = Math.atan2(
        playerState.x - targetActor.x,
        playerState.z - targetActor.z
      );
      if (targetActor.panicTimer > 0) {
        activeMission.targetX = targetActor.x;
        activeMission.targetZ = targetActor.z;
        markerMesh.position.set(targetActor.x, 0.08, targetActor.z);
      }
    }

    if (trafficCars.length > 0 && activeMission.kind === 'escort') {
      const leadCar = trafficCars[missionIndex % trafficCars.length];
      if (leadCar) {
        leadCar.targetSpeed = Math.max(14, Math.min(24, Math.abs(playerState.speed) + 4));
      }
    }

    const distToTarget = Math.hypot(
      playerState.x - activeMission.targetX,
      playerState.z - activeMission.targetZ
    );

    if (distToTarget < 6.5) {
      if (activeMission.kind === 'pickup' && activeMission.phase === 'to_client') {
        activeMission.phase = 'to_target';
        passengerOnBoard = true;
        if (targetActor) targetActor.wrapper.visible = false;

        const dest = pickSidewalkPoint(playerState.x, playerState.z, 75, 175);
        activeMission.targetX = dest.x;
        activeMission.targetZ = dest.z;
        markerMesh.position.set(dest.x, 0.08, dest.z);
        markerMat.color.setHex(0x22c55e);
        onMissionEvent?.('pickup', activeMission);
      } else {
        completedCount++;
        score += activeMission.reward;
        const finished = { ...activeMission };
        missionIndex++;
        releaseTargetActor();
        startMission(playerState.x, playerState.z);
        onMissionEvent?.('completed', finished);
      }
    } else if (elapsedInMission >= activeMission.duration) {
      const expired = { ...activeMission };
      missionIndex++;
      releaseTargetActor();
      startMission(playerState.x, playerState.z);
      onMissionEvent?.('expired', expired);
    }

    emitHud();
  }

  function reset(playerX = 0, playerZ = 0) {
    missionIndex = 0;
    completedCount = 0;
    score = 0;
    releaseTargetActor();
    startMission(playerX, playerZ);
    emitHud();
  }

  return { update, reset };
}
