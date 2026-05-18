const MODULE_ID = "sw5e-dueling-fvtt";

const ACTIONS = {
  attack: {
    label: "Attack",
    icon: "fa-solid fa-burst",
    beats: "feint",
    losesTo: "defend"
  },
  defend: {
    label: "Defend",
    icon: "fa-solid fa-shield-halved",
    beats: "attack",
    losesTo: "feint"
  },
  feint: {
    label: "Feint",
    icon: "fa-solid fa-mask",
    beats: "defend",
    losesTo: "attack"
  }
};

const TIE_POLICIES = {
  none: "No strikes",
  both: "Both score"
};

const PROCESSED_SIGNALS = new Set();
let _roundTimeout = null;

function esc(str) {
  return foundry.utils.escapeHTML(String(str ?? ""));
}

Hooks.once("init", () => {
  console.log(`${MODULE_ID} | Initializing`);
});

Hooks.once("ready", () => {
  registerSettings();

  game.socket.on(`module.${MODULE_ID}`, handleSocketMessage);
});

function registerSettings() {
  game.settings.register(MODULE_ID, "activeDuel", {
    name: `${MODULE_ID}.setting.activeDuel.name`,
    scope: "world",
    config: false,
    type: Object,
    default: {}
  });

  game.settings.register(MODULE_ID, "duelSignal", {
    name: `${MODULE_ID}.setting.duelSignal.name`,
    scope: "world",
    config: false,
    type: Object,
    default: {}
  });

  game.settings.register(MODULE_ID, "defaultStrikesToWin", {
    name: `${MODULE_ID}.setting.defaultStrikesToWin.name`,
    hint: `${MODULE_ID}.setting.defaultStrikesToWin.hint`,
    scope: "world",
    config: true,
    type: Number,
    default: 3,
    range: { min: 1, max: 10, step: 1 }
  });

  game.settings.register(MODULE_ID, "choiceTimeoutSeconds", {
    name: `${MODULE_ID}.setting.choiceTimeoutSeconds.name`,
    hint: `${MODULE_ID}.setting.choiceTimeoutSeconds.hint`,
    scope: "world",
    config: true,
    type: String,
    choices: {
      "0": `${MODULE_ID}.setting.choiceTimeoutSeconds.disabled`,
      "30": `${MODULE_ID}.setting.choiceTimeoutSeconds.30s`,
      "60": `${MODULE_ID}.setting.choiceTimeoutSeconds.60s`,
      "120": `${MODULE_ID}.setting.choiceTimeoutSeconds.120s`
    },
    default: "0"
  });

  game.settings.register(MODULE_ID, "dialogPreset", {
    name: `${MODULE_ID}.setting.dialogPreset.name`,
    hint: `${MODULE_ID}.setting.dialogPreset.hint`,
    scope: "client",
    config: true,
    type: String,
    choices: {
      compact: `${MODULE_ID}.setting.dialogPreset.compact`,
      standard: `${MODULE_ID}.setting.dialogPreset.standard`,
      wide: `${MODULE_ID}.setting.dialogPreset.wide`
    },
    default: "standard"
  });

  game.settings.register(MODULE_ID, "showRulesTriangle", {
    name: `${MODULE_ID}.setting.showRulesTriangle.name`,
    hint: `${MODULE_ID}.setting.showRulesTriangle.hint`,
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "compactActionCards", {
    name: `${MODULE_ID}.setting.compactActionCards.name`,
    hint: `${MODULE_ID}.setting.compactActionCards.hint`,
    scope: "client",
    config: true,
    type: Boolean,
    default: false
  });
}

Hooks.on("preUpdateActor", handleActorDamagePreview);
Hooks.on("updateSetting", handleSettingSignal);

Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user.isGM) return;

  const tokenControls = Array.isArray(controls)
    ? controls.find(control => control.name === "token" || control.name === "tokens")
    : controls.tokens;

  if (!tokenControls) return;

  const duelTool = {
    name: "duel",
    title: "Start SW5e Duel",
    icon: "fa-solid fa-swords",
    order: Object.keys(tokenControls.tools).length,
    button: true,
    visible: game.user.isGM,
    onChange: () => startDuelFromSelectedTokens()
  };

  const endDuelTool = {
    name: "end-duel",
    title: "End Active Duel",
    icon: "fa-solid fa-flag-checkered",
    order: (Array.isArray(tokenControls.tools) ? tokenControls.tools.length : Object.keys(tokenControls.tools).length) + 1,
    button: true,
    visible: game.user.isGM,
    onChange: () => endActiveDuel()
  };

  if (Array.isArray(tokenControls.tools)) {
    tokenControls.tools.push(duelTool);
    tokenControls.tools.push(endDuelTool);
  } else {
    tokenControls.tools.duel = duelTool;
    tokenControls.tools["end-duel"] = endDuelTool;
  }
});

async function startDuelFromSelectedTokens() {
  const selected = canvas.tokens.controlled;

  if (selected.length !== 2) {
    ui.notifications.warn("Select exactly two tokens to start a duel.");
    return;
  }

  const config = await promptDuelConfig(selected);
  if (!config) return;

  const duel = {
    id: foundry.utils.randomID(),
    sceneId: canvas.scene.id,
    combatants: selected.map(token => ({
      id: foundry.utils.randomID(),
      tokenId: token.id,
      actorUuid: token.actor?.uuid,
      name: token.name,
      tokenImg: token.document.texture.src,
      userId: findUserForActor(token.actor)?.id ?? game.user.id,
      userIds: findUsersForActor(token.actor).map(user => user.id),
      attackBonus: token.actor ? getDefaultAttackBonus(token.actor) : 0,
      extraAttack: false,
      weaponStyle: "melee",
      weaponUuid: "",
      playerSelectWeapon: false,
      weapons: getActorWeaponOptions(token.actor).map(({ item, ...weapon }) => weapon),
      choice: null,
      roll: null,
      strikes: 0
    })),
    round: 1,
    strikesToWin: config.strikesToWin,
    tiePolicy: config.tiePolicy,
    status: "active"
  };

  for (const [index, combatant] of duel.combatants.entries()) {
    combatant.attackBonus = config.combatants[index].attackBonus;
    combatant.extraAttack = config.combatants[index].extraAttack;
    combatant.weaponStyle = config.combatants[index].weaponStyle;
    combatant.weaponUuid = config.combatants[index].weaponUuid;
    combatant.playerSelectWeapon = config.combatants[index].playerSelectWeapon;
  }

  duel.journalUuid = await appendDuelJournal(duel, renderDuelStartMessage(duel), { start: true });

  await game.settings.set(MODULE_ID, "activeDuel", duel);

  beginDuelRound(duel);
}

function findUserForActor(actor) {
  return findUsersForActor(actor)[0] ?? null;
}

function findUsersForActor(actor) {
  if (!actor) return [game.user];

  const users = game.users.filter(user =>
    user.active &&
    !user.isGM &&
    (user.character?.id === actor.id || actor.testUserPermission(user, "OWNER"))
  );

  return users.length ? users : [game.user];
}

function isPlayerCharacter(actor) {
  if (!actor) return false;

  return game.users.some(user =>
    !user.isGM &&
    (user.character?.id === actor.id || actor.testUserPermission(user, "OWNER"))
  );
}

function renderDuelTemplate(data) {
  const template = `modules/${MODULE_ID}/templates/duel-choice.hbs`;
  const renderer = foundry.applications?.handlebars?.renderTemplate ?? renderTemplate;
  return renderer(template, data);
}

function getDialogSizing(kind = "choice") {
  const preset = game.settings.get(MODULE_ID, "dialogPreset") ?? "standard";
  const sizes = {
    config: {
      compact: { width: 440 },
      standard: { width: 540 },
      wide: { width: 680 }
    },
    choice: {
      compact: { width: 520 },
      standard: { width: 660 },
      wide: { width: 820 }
    },
    weapon: {
      compact: { width: 360 },
      standard: { width: 440 },
      wide: { width: 520 }
    }
  };

  return sizes[kind]?.[preset] ?? sizes.choice.standard;
}

function getDialogClasses(kind, classes = []) {
  const preset = game.settings.get(MODULE_ID, "dialogPreset") ?? "standard";
  const compactCards = game.settings.get(MODULE_ID, "compactActionCards");

  return [
    "sw5e-duel-dialog",
    `sw5e-dialog-${kind}`,
    `sw5e-dialog-${preset}`,
    compactCards ? "sw5e-compact-actions" : "",
    ...classes
  ].filter(Boolean);
}

function renderDuelDialog({ title, content, buttons, submit, classes = [], onRender, onClose, kind = "choice" }) {
  const DialogV2 = foundry.applications?.api?.DialogV2;
  const sizing = getDialogSizing(kind);
  const dialogClasses = getDialogClasses(kind, classes);

  if (DialogV2) {
    const dialog = new DialogV2({
      window: { title, resizable: true },
      position: sizing,
      content,
      classes: dialogClasses,
      buttons,
      submit
    });

    if (onRender) dialog.addEventListener("render", () => onRender(dialog));
    if (onClose) dialog.addEventListener("close", () => onClose(dialog));
    dialog.render({ force: true });
    return dialog;
  }

  const dialog = new Dialog({
    title,
    content,
    buttons: Object.fromEntries(buttons.map(button => ([
      button.action,
      {
        label: button.label,
        icon: button.icon,
        callback: html => {
          const form = html[0].querySelector("form");
          const fakeButton = { form };
          const result = button.callback?.(null, fakeButton, dialog) ?? button.action;
          submit?.(result);
        }
      }
    ]))),
    default: buttons.find(button => button.default)?.action ?? buttons[0]?.action,
    close: () => onClose?.(dialog)
  }, {
    classes: dialogClasses,
    width: sizing.width
  });

  dialog.render(true);
  if (onRender) window.setTimeout(() => onRender(dialog), 0);
  return dialog;
}

async function promptDuelConfig(tokens) {
  const content = await renderDuelTemplate({
    mode: "config",
    isConfig: true,
    defaultStrikesToWin: game.settings.get(MODULE_ID, "defaultStrikesToWin") ?? 3,
    actions: Object.entries(ACTIONS).map(([id, action]) => ({ id, ...action })),
    tiePolicies: Object.entries(TIE_POLICIES).map(([id, label]) => ({ id, label })),
    combatants: tokens.map(token => {
      const weaponStyle = guessWeaponStyle(token.actor);
      const weapons = getActorWeaponOptions(token.actor);
      const selectedWeapon = weapons[0] ?? null;
      const selectedWeaponData = selectedWeapon ? getWeaponDuelData(selectedWeapon.item, token.actor) : null;

      return {
        name: token.name,
        attackBonus: selectedWeaponData?.attackBonus ?? (token.actor ? getDefaultAttackBonus(token.actor) : 0),
        weaponStyle: selectedWeaponData?.weaponStyle ?? weaponStyle,
        isMelee: (selectedWeaponData?.weaponStyle ?? weaponStyle) === "melee",
        isBlaster: (selectedWeaponData?.weaponStyle ?? weaponStyle) === "blaster",
        canPlayerChooseWeapon: isPlayerCharacter(token.actor),
        weapons: weapons.map((weapon, index) => ({
          ...weapon,
          selected: index === 0
        }))
      };
    })
  });

  return new Promise(resolve => {
    renderDuelDialog({
      title: "Start SW5e Duel",
      content,
      kind: "config",
      buttons: [
        {
          action: "start",
          label: "Start Duel",
          icon: '<i class="fa-solid fa-swords"></i>',
          default: true,
          callback: (event, button) => {
            const form = button.form;
            const data = new FormData(form);

            return {
              strikesToWin: Math.max(1, Number(data.get("strikesToWin") || 3)),
              tiePolicy: data.get("tiePolicy") || "none",
              combatants: tokens.map((token, index) => ({
                attackBonus: Number(data.get(`combatants.${index}.attackBonus`) || 0),
                extraAttack: data.get(`combatants.${index}.extraAttack`) === "on",
                weaponStyle: data.get(`combatants.${index}.weaponStyle`) || "melee",
                weaponUuid: data.get(`combatants.${index}.weaponUuid`) || "",
                playerSelectWeapon: data.get(`combatants.${index}.playerSelectWeapon`) === "on"
              }))
            };
          }
        },
        {
          action: "cancel",
          label: "Cancel",
          callback: () => null
        }
      ],
      submit: result => resolve(result),
      onRender: dialog => attachWeaponMenuHandlers(dialog),
      onClose: () => resolve(null)
    });
  });
}

function getDefaultAttackBonus(actor) {
  const system = actor.system ?? {};
  const attributes = system.attributes ?? {};
  const prof = Number(attributes.prof ?? attributes.profBonus ?? 0);
  const str = Number(system.abilities?.str?.mod ?? 0);
  const dex = Number(system.abilities?.dex?.mod ?? 0);
  return prof + Math.max(str, dex);
}

function guessWeaponStyle(actor) {
  const items = actor?.items?.contents ?? [];
  const weaponNames = items
    .filter(item => item.type === "weapon" || item.system?.weaponType || item.system?.properties)
    .map(item => `${item.name} ${item.system?.weaponType ?? ""} ${item.system?.activation?.type ?? ""}`.toLowerCase());

  return weaponNames.some(name => name.includes("blaster") || name.includes("rifle") || name.includes("pistol"))
    ? "blaster"
    : "melee";
}

function getActorWeaponOptions(actor) {
  if (!actor) return [];

  return (actor.items?.contents ?? [])
    .filter(isWeaponItem)
    .map(item => {
      const weaponData = getWeaponDuelData(item, actor);

      return {
        uuid: item.uuid,
        name: item.name,
        attackBonus: weaponData.attackBonus,
        weaponStyle: weaponData.weaponStyle,
        item
      };
    });
}

function isWeaponItem(item) {
  if (item.type === "weapon") return true;

  const text = [
    item.name,
    item.type,
    item.system?.weaponType,
    item.system?.type?.value,
    item.system?.actionType
  ].join(" ").toLowerCase();

  return text.includes("weapon") || text.includes("blaster") || text.includes("rifle") || text.includes("pistol") || text.includes("saber");
}

function attachWeaponMenuHandlers(dialog) {
  const root = dialog.element instanceof HTMLElement
    ? dialog.element
    : dialog.element?.[0] ?? dialog.element?.get?.(0);
  if (!root) return;

  for (const select of root.querySelectorAll(".sw5e-weapon-select")) {
    select.addEventListener("change", () => {
      applySelectedWeapon(root, select);
    });

    applySelectedWeapon(root, select);
  }

  for (const toggle of root.querySelectorAll(".sw5e-player-weapon-toggle")) {
    toggle.addEventListener("change", () => {
      updatePlayerWeaponToggle(root, toggle);
    });

    updatePlayerWeaponToggle(root, toggle);
  }
}

function applySelectedWeapon(root, select) {
  const index = Number(select.dataset.combatantIndex);
  const option = select.selectedOptions[0];
  const container = root.querySelector(`.sw5e-duel-combatant[data-combatant-index="${index}"]`);

  if (!container || !option?.value) return;

  setWeaponFormValues(
    container,
    index,
    option.value,
    Number(option.dataset.attackBonus || 0),
    option.dataset.weaponStyle || "melee"
  );

}

function setWeaponFormValues(container, index, weaponUuid, attackBonus, weaponStyle) {
  container.querySelector(`[name="combatants.${index}.attackBonus"]`).value = attackBonus;
  container.querySelector(`[name="combatants.${index}.weaponStyle"]`).value = weaponStyle;
  container.querySelector(`[name="combatants.${index}.weaponUuid"]`).value = weaponUuid;
}

function updatePlayerWeaponToggle(root, toggle) {
  const index = Number(toggle.dataset.combatantIndex);
  const container = root.querySelector(`.sw5e-duel-combatant[data-combatant-index="${index}"]`);
  if (!container) return;

  container.classList.toggle("player-chooses-weapon", toggle.checked);

  const weaponSelect = container.querySelector(".sw5e-weapon-select");
  if (weaponSelect) weaponSelect.disabled = toggle.checked;

  for (const input of container.querySelectorAll(".sw5e-gm-attack-field input, .sw5e-gm-style-field select, .sw5e-extra-attack-field input")) {
    input.disabled = toggle.checked;
  }
}

function getWeaponDuelData(item, actor) {
  return {
    attackBonus: getWeaponAttackBonus(item, actor),
    weaponStyle: guessItemWeaponStyle(item)
  };
}

function getWeaponAttackBonus(item, actor) {
  const system = item.system ?? {};
  const explicitBonus = firstNumber(
    system.attackBonus,
    system.attack?.bonus,
    system.bonus,
    system.toHit,
    system.action?.attackBonus
  );

  if (explicitBonus !== null) return explicitBonus;

  const actorSystem = actor?.system ?? {};
  const prof = Number(actorSystem.attributes?.prof ?? actorSystem.attributes?.profBonus ?? 0);
  const str = Number(actorSystem.abilities?.str?.mod ?? 0);
  const dex = Number(actorSystem.abilities?.dex?.mod ?? 0);
  const style = guessItemWeaponStyle(item);

  // Check weapon proficiency — SW5e stores it as system.proficient (bool) or system.prof.multiplier (0/1/2)
  const profMultiplier = Number(system.prof?.multiplier ?? (system.proficient ? 1 : null) ?? 1);
  const profBonus = Math.floor(prof * profMultiplier);

  return profBonus + (style === "blaster" ? dex : Math.max(str, dex));
}

function guessItemWeaponStyle(item) {
  const text = [
    item.name,
    item.type,
    item.system?.weaponType,
    item.system?.type?.value,
    item.system?.actionType,
    item.system?.properties
  ].join(" ").toLowerCase();

  return text.includes("blaster") || text.includes("rifle") || text.includes("pistol") || text.includes("ranged")
    ? "blaster"
    : "melee";
}

function firstNumber(...values) {
  for (const value of values) {
    if (value === undefined || value === null || value === "") continue;

    const number = Number(String(value).replace(/[^\d+-]/g, ""));
    if (!Number.isNaN(number)) return number;
  }

  return null;
}

async function handleActorDamagePreview(actor, changes) {
  const oldHp = Number(foundry.utils.getProperty(actor, "system.attributes.hp.value"));
  const newHp = Number(changes["system.attributes.hp.value"] ?? foundry.utils.getProperty(changes, "system.attributes.hp.value"));

  if (Number.isNaN(oldHp) || Number.isNaN(newHp) || newHp >= oldHp) return;

  const duel = await game.settings.get(MODULE_ID, "activeDuel");
  if (!duel || duel.status !== "active") return;

  const combatant = duel.combatants.find(entry => entry.actorUuid === actor.uuid);
  if (!combatant) return;

  flashDuelDamage(combatant.id);

  if (game.user.isGM) {
    sendDuelSignal({
      type: "damageFlash",
      combatantId: combatant.id
    });
  }
}

function requestChoices(duel) {
  for (const combatant of duel.combatants) {
    const userIds = combatant.userIds?.length ? combatant.userIds : [combatant.userId];
    const payload = {
      type: "chooseAction",
      duelId: duel.id,
      duel,
      combatantId: combatant.id,
      userId: combatant.userId,
      userIds
    };

    if (userIds.includes(game.user.id)) {
      showChoiceDialog(payload);
      continue;
    }

    sendDuelSignal(payload);
  }

  if (game.user.isGM) startRoundTimeout(duel);
}

async function beginDuelRound(duel) {
  const pendingWeaponChoices = duel.combatants.filter(combatant =>
    combatant.playerSelectWeapon &&
    !combatant.weaponChosen
  );

  if (pendingWeaponChoices.length) {
    requestWeaponChoices(duel, pendingWeaponChoices);
    return;
  }

  broadcastDuelVisual(duel, ["idle", "idle"]);
  requestChoices(duel);
}

function requestWeaponChoices(duel, combatants = duel.combatants) {
  for (const combatant of combatants) {
    const userIds = combatant.userIds?.length ? combatant.userIds : [combatant.userId];
    const payload = {
      type: "chooseWeapon",
      duelId: duel.id,
      duel,
      combatantId: combatant.id,
      userId: combatant.userId,
      userIds
    };

    if (userIds.includes(game.user.id)) {
      showPlayerWeaponDialog(duel, combatant);
      continue;
    }

    sendDuelSignal(payload);
  }
}

function startRoundTimeout(duel) {
  const seconds = Number(game.settings.get(MODULE_ID, "choiceTimeoutSeconds") ?? 0);
  if (!seconds) return;

  clearRoundTimeout();
  _roundTimeout = window.setTimeout(() => {
    autoSubmitMissingChoices(duel.id);
  }, seconds * 1000);
}

function clearRoundTimeout() {
  if (_roundTimeout !== null) {
    window.clearTimeout(_roundTimeout);
    _roundTimeout = null;
  }
}

async function autoSubmitMissingChoices(duelId) {
  const duel = await game.settings.get(MODULE_ID, "activeDuel");
  if (!duel || duel.id !== duelId || duel.status !== "active") return;

  for (const combatant of duel.combatants) {
    if (!combatant.choice) {
      await recordChoice(duelId, combatant.id, "defend");
    }
  }
}

async function endActiveDuel() {
  const duel = await game.settings.get(MODULE_ID, "activeDuel");
  if (!duel || duel.status !== "active") {
    ui.notifications.warn("No active duel to end.");
    return;
  }

  const escName = str => foundry.utils.escapeHTML(String(str ?? ""));
  const content = `<p>End the duel between <strong>${escName(duel.combatants[0].name)}</strong> and <strong>${escName(duel.combatants[1].name)}</strong>?</p>`;

  const DialogV2 = foundry.applications?.api?.DialogV2;
  const confirmed = DialogV2
    ? await DialogV2.confirm({ window: { title: "End Active Duel" }, content })
    : await Dialog.confirm({ title: "End Active Duel", content });
  if (!confirmed) return;

  clearRoundTimeout();
  duel.status = "cancelled";
  await game.settings.set(MODULE_ID, "activeDuel", duel);
  broadcastClearDuelVisual();
  ui.notifications.info("Duel cancelled.");
}

async function handleSocketMessage(payload) {
  await handleDuelMessage(payload);
}

async function handleSettingSignal(setting, changes) {
  const key = setting.key ?? setting.id ?? setting._id;
  const namespace = setting.namespace ?? setting.system;
  if (key !== `${MODULE_ID}.duelSignal` && !(namespace === MODULE_ID && key === "duelSignal")) return;

  const signal = changes?.value ?? setting.value;
  const payload = signal?.payload ?? signal;
  if (!payload?.type) return;

  await handleDuelMessage(payload);
}

async function handleDuelMessage(payload) {
  if (!payload) return;
  if (isDuplicateSignal(payload)) return;

  if (payload.type === "choiceMade" && game.user.isGM) {
    await recordChoice(payload.duelId, payload.combatantId, payload.action);
    return;
  }

  if (payload.type === "weaponChosen" && game.user.isGM) {
    await recordWeaponChoice(payload);
    return;
  }

  if (payload.type === "chooseWeapon") {
    const canChoose = await canCurrentUserChoose(payload);
    if (!canChoose) return;

    const duel = payload.duel ?? await game.settings.get(MODULE_ID, "activeDuel");
    const combatant = duel?.combatants?.find(entry => entry.id === payload.combatantId);
    if (duel && combatant) await showPlayerWeaponDialog(duel, combatant);
    return;
  }

  if (payload.type === "renderVisual") {
    renderDuelOverlay(payload.duel, payload.poses ?? ["idle", "idle"], payload.finished ?? false, payload.loserId ?? null);
    return;
  }

  if (payload.type === "clearVisual") {
    clearDuelOverlay();
    return;
  }

  if (payload.type === "victoryVisual") {
    renderVictoryOverlay(payload.duel, payload.winnerId);
    return;
  }

  if (payload.type === "damageFlash") {
    flashDuelDamage(payload.combatantId);
    return;
  }

  if (payload.type === "chooseAction") {
    const canChoose = await canCurrentUserChoose(payload);
    if (!canChoose) return;

    await showChoiceDialog(payload);
  }
}

async function recordWeaponChoice(payload) {
  const duel = foundry.utils.deepClone(await game.settings.get(MODULE_ID, "activeDuel"));
  if (!duel || duel.id !== payload.duelId || duel.status !== "active") return;

  const combatant = duel.combatants.find(entry => entry.id === payload.combatantId);
  if (!combatant) return;

  combatant.weaponUuid = payload.weaponUuid ?? combatant.weaponUuid;
  combatant.attackBonus = Number(payload.attackBonus ?? combatant.attackBonus);
  combatant.weaponStyle = payload.weaponStyle ?? combatant.weaponStyle;
  combatant.weaponChosen = true;

  await game.settings.set(MODULE_ID, "activeDuel", duel);

  if (duel.combatants.every(entry => !entry.playerSelectWeapon || entry.weaponChosen)) {
    beginDuelRound(duel);
  }
}

function sendDuelSignal(payload) {
  payload.signalId ??= foundry.utils.randomID();

  try {
    game.socket.emit(`module.${MODULE_ID}`, payload);
  } catch (error) {
    console.warn(`${MODULE_ID} | Socket signal failed, using setting fallback`, error);
  }

  if (game.user.isGM) {
    game.settings.set(MODULE_ID, "duelSignal", {
      id: foundry.utils.randomID(),
      timestamp: Date.now(),
      payload
    });
  }
}

function isDuplicateSignal(payload) {
  if (!payload.signalId) return false;
  if (PROCESSED_SIGNALS.has(payload.signalId)) return true;

  PROCESSED_SIGNALS.add(payload.signalId);
  if (PROCESSED_SIGNALS.size > 200) {
    const [oldest] = PROCESSED_SIGNALS;
    PROCESSED_SIGNALS.delete(oldest);
  }

  return false;
}

async function canCurrentUserChoose(payload) {
  const userIds = payload.userIds?.length ? payload.userIds : [payload.userId];
  if (userIds.includes(game.user.id)) return true;

  const combatant = payload.duel?.combatants?.find(entry => entry.id === payload.combatantId);
  if (!combatant?.actorUuid) return false;

  const actor = await fromUuid(combatant.actorUuid);
  if (!actor) return false;

  return game.user.character?.id === actor.id || actor.testUserPermission(game.user, "OWNER");
}

async function showChoiceDialog({ duelId, combatantId, duel: socketDuel }) {
  const duel = socketDuel ?? await game.settings.get(MODULE_ID, "activeDuel");
  if (!duel || duel.id !== duelId || duel.status !== "active") return;

  const combatant = duel.combatants.find(entry => entry.id === combatantId);
  if (!combatant || combatant.choice) return;

  const opponent = duel.combatants.find(entry => entry.id !== combatantId);
  const content = await renderDuelTemplate({
    mode: "choice",
    isChoice: true,
    showRulesTriangle: game.settings.get(MODULE_ID, "showRulesTriangle"),
    left: {
      ...combatant,
      pose: "idle",
      side: "left"
    },
    right: {
      ...opponent,
      pose: "idle",
      side: "right"
    },
    combatant,
    opponent,
    round: duel.round,
    actions: Object.entries(ACTIONS).map(([id, action]) => ({ id, ...action }))
  });

  renderDuelDialog({
    title: `Duel Round ${duel.round}: ${combatant.name}`,
    content,
    kind: "choice",
    classes: ["sw5e-dueling-dialog"],
    buttons: [
      {
        action: "cancel",
        label: "Cancel",
        callback: () => null
      }
    ],
    submit: action => {
      if (!action) return;
      submitChoice(duel.id, combatant.id, action);
    },
    onRender: dialog => {
      attachActionChoiceHandlers(dialog, action => {
        submitChoice(duel.id, combatant.id, action);
      });
    }
  });
}

async function showPlayerWeaponDialog(duel, combatant) {
  const options = combatant.weapons?.length
    ? combatant.weapons
    : [{ uuid: "", name: "Manual", attackBonus: combatant.attackBonus, weaponStyle: combatant.weaponStyle }];

  const content = `
    <form class="sw5e-duel-form">
      <fieldset>
        <legend>${esc(combatant.name)}</legend>
        <label class="sw5e-duel-field">
          <span>Weapon</span>
          <select name="weaponUuid">
            ${options.map((weapon, index) => `
              <option value="${esc(weapon.uuid)}" data-attack-bonus="${esc(weapon.attackBonus)}" data-weapon-style="${esc(weapon.weaponStyle)}" ${index === 0 ? "selected" : ""}>
                ${esc(weapon.name)} (+${esc(weapon.attackBonus)}, ${esc(weapon.weaponStyle)})
              </option>
            `).join("")}
          </select>
        </label>
      </fieldset>
    </form>
  `;

  renderDuelDialog({
    title: `Choose Weapon: ${combatant.name}`,
    content,
    kind: "weapon",
    buttons: [
      {
        action: "choose",
        label: "Choose",
        icon: '<i class="fa-solid fa-check"></i>',
        default: true,
        callback: (event, button) => {
          const select = button.form.querySelector('[name="weaponUuid"]');
          const option = select.selectedOptions[0];

          return {
            weaponUuid: option.value,
            attackBonus: Number(option.dataset.attackBonus || 0),
            weaponStyle: option.dataset.weaponStyle || "melee"
          };
        }
      }
    ],
    submit: data => {
      if (!data) return;

      submitWeaponChoice(duel.id, combatant.id, data);
      showChoiceDialog({
        duelId: duel.id,
        combatantId: combatant.id,
        duel: {
          ...duel,
          combatants: duel.combatants.map(entry => entry.id === combatant.id
            ? { ...entry, ...data, weaponChosen: true }
            : entry)
        }
      });
    }
  });
}

function submitWeaponChoice(duelId, combatantId, data) {
  const payload = {
    type: "weaponChosen",
    signalId: foundry.utils.randomID(),
    duelId,
    combatantId,
    ...data
  };

  if (game.user.isGM) {
    recordWeaponChoice(payload);
    return;
  }

  try {
    game.socket.emit(`module.${MODULE_ID}`, payload);
  } catch (error) {
    console.warn(`${MODULE_ID} | Socket weapon choice failed`, error);
  }
}

function attachActionChoiceHandlers(dialog, callback) {
  const root = dialog.element instanceof HTMLElement
    ? dialog.element
    : dialog.element?.[0] ?? dialog.element?.get?.(0);
  if (!root) return;

  for (const button of root.querySelectorAll(".sw5e-action-choice")) {
    button.addEventListener("click", () => {
      callback(button.dataset.action);
      dialog.close?.();
    });
  }
}

async function submitChoice(duelId, combatantId, action) {
  if (game.user.isGM) {
    await recordChoice(duelId, combatantId, action);
    return;
  }

  const payload = {
    type: "choiceMade",
    signalId: foundry.utils.randomID(),
    duelId,
    combatantId,
    action
  };

  try {
    game.socket.emit(`module.${MODULE_ID}`, payload);
  } catch (error) {
    console.warn(`${MODULE_ID} | Socket choice failed`, error);
  }
}

async function recordChoice(duelId, combatantId, action) {
  if (!ACTIONS[action]) return;

  const duel = foundry.utils.deepClone(await game.settings.get(MODULE_ID, "activeDuel"));
  if (!duel || duel.id !== duelId || duel.status !== "active") return;

  const combatant = duel.combatants.find(entry => entry.id === combatantId);
  if (!combatant) return;
  if (combatant.choice) return;

  combatant.choice = action;
  await game.settings.set(MODULE_ID, "activeDuel", duel);

  if (duel.combatants.every(entry => entry.choice)) {
    await resolveRound(duel);
  }
}

async function resolveRound(duel) {
  clearRoundTimeout();
  duel = foundry.utils.deepClone(duel);

  const [first, second] = duel.combatants;
  first.roll = await rollForCombatant(first, second);
  second.roll = await rollForCombatant(second, first);

  const winners = determineRoundWinners(first, second, duel.tiePolicy);
  for (const winner of winners) winner.strikes += 1;

  const finished = duel.combatants.some(entry => entry.strikes >= duel.strikesToWin);
  const loser = determineRoundLoser(first, second, winners);
  const duelWinners = finished
    ? duel.combatants.filter(entry => entry.strikes >= duel.strikesToWin)
    : [];

  if (finished && duelWinners.length === 1) {
    broadcastVictoryVisual(duel, duelWinners[0].id);
  } else {
    broadcastDuelVisual(duel, [first.choice, second.choice], finished, loser?.id);
  }

  await appendDuelJournal(duel, renderRoundResultMessage(duel, winners, finished));

  if (finished) {
    duel.status = "finished";
    await game.settings.set(MODULE_ID, "activeDuel", duel);
    window.setTimeout(() => broadcastClearDuelVisual(), 4500);
    return;
  }

  duel.round += 1;
  for (const combatant of duel.combatants) {
    combatant.choice = null;
    combatant.roll = null;
  }

  await game.settings.set(MODULE_ID, "activeDuel", duel);
  window.setTimeout(() => broadcastDuelVisual(duel, ["idle", "idle"]), 1600);
  requestChoices(duel);
}

async function rollForCombatant(combatant, opponent) {
  const advantageLevel = getAdvantageLevel(combatant, opponent);
  const dice = Math.abs(advantageLevel) + 1;
  const d20 = advantageLevel > 0 ? `${dice}d20kh` : advantageLevel < 0 ? `${dice}d20kl` : "1d20";
  const bonus = Number(combatant.attackBonus || 0);
  const formula = bonus ? `${d20} + ${bonus}` : d20;
  const roll = await new Roll(formula).evaluate();

  return {
    total: roll.total,
    result: roll.result,
    formula,
    advantageLevel
  };
}

function getAdvantageLevel(combatant, opponent) {
  let level = 0;
  if (ACTIONS[combatant.choice].beats === opponent.choice) level += 1;
  if (ACTIONS[combatant.choice].losesTo === opponent.choice) level -= 1;
  if (combatant.extraAttack && !opponent.extraAttack) level += 1;
  return Math.max(-3, Math.min(3, level));
}

function determineRoundWinners(first, second, tiePolicy) {
  if (first.roll.total > second.roll.total) return [first];
  if (second.roll.total > first.roll.total) return [second];
  if (tiePolicy === "both") return [first, second];
  return [];
}

function determineRoundLoser(first, second, winners) {
  if (winners.length !== 1) return null;
  return winners[0].id === first.id ? second : first;
}

async function getDuelHistoryJournal() {
  const name = "SW5e Duel History";
  let journal = game.journal.find(entry => entry.name === name);

  if (!journal) {
    journal = await JournalEntry.create({
      name,
      ownership: {
        default: CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2
      }
    });
  }

  return journal;
}

async function appendDuelJournal(duel, content, { start = false } = {}) {
  const journal = await getDuelHistoryJournal();

  if (start || !duel.journalUuid) {
    const pageName = `${duel.combatants[0].name} vs ${duel.combatants[1].name} - ${new Date().toLocaleString()}`;
    const pages = await journal.createEmbeddedDocuments("JournalEntryPage", [
      {
        name: pageName,
        type: "text",
        text: {
          format: CONST.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1,
          content: renderDuelHistoryHeader(duel, content)
        }
      }
    ]);

    return pages[0]?.uuid ?? journal.uuid;
  }

  let page = await fromUuid(duel.journalUuid);
  if (page?.documentName === "JournalEntry") page = page.pages.contents?.at(-1);

  if (!page) return appendDuelJournal(duel, content, { start: true });

  const current = page.text?.content ?? "";

  await page.update({
    "text.content": `${current}<hr />${content}`
  });

  return page.uuid;
}

function renderDuelHistoryHeader(duel, content) {
  const timestamp = new Date().toLocaleString();

  return `
    <section class="sw5e-duel-history-entry" data-duel-id="${duel.id}">
      <h2>${esc(duel.combatants[0].name)} vs ${esc(duel.combatants[1].name)}</h2>
      <p><strong>Started:</strong> ${timestamp}</p>
      ${content}
    </section>
  `;
}

function renderDuelStartMessage(duel) {
  return `
    <section class="sw5e-duel-chat">
      <h2>SW5e Duel Started</h2>
      <p><strong>${esc(duel.combatants[0].name)}</strong> vs <strong>${esc(duel.combatants[1].name)}</strong></p>
      <p>First to ${duel.strikesToWin} strikes. Tie policy: ${TIE_POLICIES[duel.tiePolicy]}.</p>
    </section>
  `;
}

function renderRoundResultMessage(duel, winners, finished) {
  const [first, second] = duel.combatants;
  const winnerText = winners.length
    ? winners.map(entry => esc(entry.name)).join(" and ")
    : "No one";
  const finalWinner = finished
    ? duel.combatants.filter(entry => entry.strikes >= duel.strikesToWin).map(entry => esc(entry.name)).join(" and ")
    : null;

  return `
    <section class="sw5e-duel-chat">
      <h2>Duel Round ${duel.round}</h2>
      ${renderArena(first, second)}
      <ol>
        <li><strong>${esc(first.name)}</strong>: ${ACTIONS[first.choice].label}, ${describeAdvantage(first.roll.advantageLevel)}, total ${first.roll.total}</li>
        <li><strong>${esc(second.name)}</strong>: ${ACTIONS[second.choice].label}, ${describeAdvantage(second.roll.advantageLevel)}, total ${second.roll.total}</li>
      </ol>
      <p><strong>${winnerText}</strong> scores this round.</p>
      <p>${esc(first.name)}: ${first.strikes}/${duel.strikesToWin} strikes | ${esc(second.name)}: ${second.strikes}/${duel.strikesToWin} strikes</p>
      ${finalWinner ? `<h3>${finalWinner} wins the duel.</h3>` : ""}
    </section>
  `;
}

function renderArena(left, right) {
  return `
    <div class="sw5e-duel-arena is-chat">
      ${renderDuelist(left, "left", left.choice ?? "idle")}
      <div class="sw5e-duel-floor"></div>
      ${renderDuelist(right, "right", right.choice ?? "idle")}
    </div>
  `;
}

function broadcastDuelVisual(duel, poses = ["idle", "idle"], finished = false, loserId = null) {
  renderDuelOverlay(duel, poses, finished, loserId);
  sendDuelSignal({
    type: "renderVisual",
    duel,
    poses,
    finished,
    loserId
  });
}

function broadcastClearDuelVisual() {
  clearDuelOverlay();
  sendDuelSignal({ type: "clearVisual" });
}

function broadcastVictoryVisual(duel, winnerId) {
  renderVictoryOverlay(duel, winnerId);
  sendDuelSignal({
    type: "victoryVisual",
    duel,
    winnerId
  });
}

function renderDuelOverlay(duel, poses = ["idle", "idle"], finished = false, loserId = null) {
  const [left, right] = duel.combatants;
  let overlay = document.getElementById("sw5e-duel-overlay");

  if (!overlay) {
    overlay = document.createElement("section");
    overlay.id = "sw5e-duel-overlay";
    overlay.className = "sw5e-duel-overlay";
    document.body.appendChild(overlay);
  }

  overlay.classList.remove("is-hiding");
  overlay.classList.remove("is-left-loser", "is-right-loser");
  overlay.classList.toggle("is-finished", finished);

  const loserSide = duel.combatants[0]?.id === loserId ? "left" : duel.combatants[1]?.id === loserId ? "right" : null;
  if (loserSide) overlay.classList.add(`is-${loserSide}-loser`);

  overlay.innerHTML = `
    <div class="sw5e-duel-overlay-frame">
      <button type="button" class="sw5e-duel-close" title="Close duel display" aria-label="Close duel display">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="sw5e-duel-round">Round ${duel.round}</div>
      <div class="sw5e-duel-score">${left.strikes}/${duel.strikesToWin} - ${right.strikes}/${duel.strikesToWin}</div>
      ${renderArenaMarkup(left, right, poses)}
    </div>
  `;

  overlay.querySelector(".sw5e-duel-close")?.addEventListener("click", () => {
    if (game.user.isGM) {
      broadcastClearDuelVisual();
      return;
    }

    clearDuelOverlay();
  });
}

function renderVictoryOverlay(duel, winnerId) {
  const winner = duel.combatants.find(entry => entry.id === winnerId);
  if (!winner) return;

  let overlay = document.getElementById("sw5e-duel-overlay");

  if (!overlay) {
    overlay = document.createElement("section");
    overlay.id = "sw5e-duel-overlay";
    overlay.className = "sw5e-duel-overlay";
    document.body.appendChild(overlay);
  }

  overlay.classList.remove("is-hiding", "is-left-loser", "is-right-loser");
  overlay.classList.add("is-victory");
  overlay.innerHTML = `
    <div class="sw5e-victory-frame">
      <button type="button" class="sw5e-duel-close" title="Close duel display" aria-label="Close duel display">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="sw5e-victory-portrait">
        <img src="${esc(winner.tokenImg)}" alt="${esc(winner.name)}" />
      </div>
      <h2>${esc(winner.name)}</h2>
      <p>Wins the duel</p>
      <div class="sw5e-victory-stage">
        ${renderDuelist(winner, "winner", "celebrate")}
      </div>
    </div>
  `;

  overlay.querySelector(".sw5e-duel-close")?.addEventListener("click", () => {
    if (game.user.isGM) {
      broadcastClearDuelVisual();
      return;
    }

    clearDuelOverlay();
  });
}

function clearDuelOverlay() {
  const overlay = document.getElementById("sw5e-duel-overlay");
  if (!overlay) return;

  overlay.classList.add("is-hiding");
  window.setTimeout(() => overlay.remove(), 250);
}

function flashDuelDamage(combatantId) {
  const overlay = document.getElementById("sw5e-duel-overlay");
  if (!overlay) return;

  overlay.classList.remove("is-damaged", "is-left-damaged", "is-right-damaged");

  const damagedSide = overlay.querySelector(`.sw5e-duelist[data-combatant-id="${combatantId}"]`)?.dataset.side;
  if (damagedSide) overlay.classList.add(`is-${damagedSide}-damaged`);

  window.setTimeout(() => overlay.classList.add("is-damaged"), 20);
  window.setTimeout(() => {
    overlay.classList.remove("is-damaged", "is-left-damaged", "is-right-damaged");
  }, 620);
}

function renderArenaMarkup(left, right, poses = ["idle", "idle"]) {
  return `
    <div class="sw5e-duel-arena">
      ${renderDuelist(left, "left", poses[0] ?? "idle")}
      <div class="sw5e-duel-floor"></div>
      ${renderDuelist(right, "right", poses[1] ?? "idle")}
    </div>
  `;
}

function renderDuelist(combatant, side, pose) {
  const weaponStyle = combatant.weaponStyle || "melee";

  return `
    <div class="sw5e-duelist is-${side} weapon-${weaponStyle}" data-combatant-id="${esc(combatant.id)}" data-side="${side}">
      <div class="sw5e-duel-portrait">
        <img src="${esc(combatant.tokenImg)}" alt="${esc(combatant.name)}" />
        <span>${esc(combatant.name)}</span>
      </div>
      <div class="sw5e-stickman pose-${pose} weapon-${weaponStyle}">
        <span class="head"></span>
        <span class="body"></span>
        <span class="arm arm-a"></span>
        <span class="arm arm-b"></span>
        <span class="leg leg-a"></span>
        <span class="leg leg-b"></span>
        <span class="blade"></span>
        <span class="blaster"></span>
        <span class="shot"></span>
        <span class="guard"></span>
      </div>
    </div>
  `;
}

function describeAdvantage(level) {
  if (level > 1) return `advantage x${level}`;
  if (level === 1) return "advantage";
  if (level < -1) return `disadvantage x${Math.abs(level)}`;
  if (level === -1) return "disadvantage";
  return "normal roll";
}
