(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var client = null;
  var token = new URLSearchParams(window.location.search).get("token") || "";
  var connection = "";
  var connectionBlocked = false;
  var story = null;
  var timer = null;
  var poller = null;
  var lastSync = 0;
  var busy = false;
  var challengeBusy = false;
  var challengeFeedback = "";
  var challengeFeedbackId = "";
  var challengeWriteVersion = 0;
  var challengeAttempts = new Map();
  var challengeGenerationErrorId = "";
  var teamworkClueId = "";
  var teamworkClueNumber = null;
  var teamworkClueError = "";
  var teamworkClueLoading = false;
  var characterSession = "";
  var characterLoaded = false;
  var characterLoading = false;
  var characterSaving = false;
  var characterError = "";
  var characterNotice = "";
  var timerAtZeroSync = false;
  var finishStatus = null;
  var finishError = "";
  var finishBusy = false;
  var finishVersion = 0;
  var finishReturnPending = false;

  function showMessage(title, message) {
    $("child-message").classList.remove("hidden");
    $("child-message").querySelector("h1").textContent = title;
    $("child-message").querySelector(".lead").textContent = message;
    $("child-story").classList.add("hidden");
    $("join-form").classList.add("hidden");
  }

  async function loadCharacter() {
    if (!story || characterLoading) return;
    var sessionId = story.id;
    var requestConnection = connection;
    characterLoading = true;
    characterError = "";
    renderCharacterSetup();
    try {
      var result = await client.rpc("child_get_character", { p_token: token, p_connection: requestConnection });
      if (!story || story.id !== sessionId || requestConnection !== connection) return;
      if (result.error) {
        if (connectionError(result.error)) return;
        throw result.error;
      }
      var data = result.data;
      if (!data || typeof data.name !== "string" || (data.gender !== "girl" && data.gender !== "boy") ||
          typeof data.saved !== "boolean" ||
          (data.strength !== null && typeof data.strength !== "string") ||
          (data.item !== null && typeof data.item !== "string")) throw new Error("Invalid character response.");
      $("player-character-name").value = data.name;
      $("player-character-gender").value = data.gender;
      $("player-character-strength").value = data.strength || "";
      $("player-character-item").value = data.item || "";
      characterLoaded = true;
      characterNotice = data.saved ? "Your character is saved. You can change it until the story starts being created." : "";
    } catch (error) {
      if (story && story.id === sessionId) characterError = "Couldn't load your character. Check your connection and retry.";
    } finally {
      characterLoading = false;
      renderCharacterSetup();
    }
  }

  function renderCharacterSetup() {
    var pending = Boolean(story && story.character_setup && !story.started && !story.ended && !story.generated_story);
    $("player-character").classList.toggle("hidden", !pending);
    if (!pending) return;
    if (characterSession !== story.id) {
      characterSession = story.id;
      characterLoaded = false;
      characterLoading = false;
      characterError = "";
      characterNotice = "";
    }
    var locked = Boolean(story.characters_locked);
    $("player-character-form").classList.toggle("hidden", locked);
    $("player-character-title").textContent = locked ? "Your story is being created" : "Create your character";
    $("player-character-intro").textContent = locked ? "Your characters are ready. Please wait for the opening chapter." :
      "Complete each field to create your hero. Your story will be created once everyone has saved their character.";
    $("player-character-save").disabled = !characterLoaded || characterSaving || locked;
    $("player-character-status").textContent = characterError || characterNotice ||
      (characterLoading ? "Loading your character..." : "");
    $("retry-character").classList.toggle("hidden", !characterError || locked || characterLoaded);
    if (!locked && !characterLoaded && !characterLoading && !characterError) loadCharacter();
  }

  async function saveCharacter(event) {
    event.preventDefault();
    if (!story || !characterLoaded || characterSaving || story.characters_locked) return;
    var sessionId = story.id;
    characterSaving = true;
    characterError = "";
    characterNotice = "Saving your character...";
    renderCharacterSetup();
    try {
      var result = await client.rpc("child_save_character", {
        p_token: token, p_connection: connection, p_name: $("player-character-name").value,
        p_gender: $("player-character-gender").value, p_strength: $("player-character-strength").value,
        p_item: $("player-character-item").value
      });
      if (!story || story.id !== sessionId) return;
      if (result.error) {
        if (connectionError(result.error)) return;
        throw result.error;
      }
      if (!result.data || result.data.saved !== true) throw new Error("Invalid save confirmation.");
      characterNotice = "Character saved! You can change it until the story starts being created.";
    } catch (error) {
      characterError = "Couldn't save your character: " + (error.message || "Connection failed.");
    } finally {
      characterSaving = false;
      renderCharacterSetup();
    }
  }
  function connectionError(error) {
    var message = error && error.message || "";
    if (/^Adventure has ended$/i.test(message)) {
      returnToJoin();
      return true;
    }
    if (!/Player (link already in use|connection released|connection expired)/i.test(message)) return false;
    connectionBlocked = true;
    stopLocalTimer();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    story = null;
    var inUse = /link already in use/i.test(message);
    showMessage(inUse ? "This player link is already in use." : "Your connection has ended.",
      inUse ?
        "Ask your Game Master to release the connection, or wait two minutes after the other device disconnects." :
        "Try connecting again. If another device is using your link, ask your Game Master for help.");
    $("retry-connection").classList.remove("hidden");
    return true;
  }

  function newConnection() {
    connection = window.StoryBridge.makeToken();
    window.localStorage.setItem("storybridge.connection." + token, connection);
  }

  function returnToJoin() {
    connectionBlocked = true;
    stopLocalTimer();
    if (poller !== null) window.clearInterval(poller);
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    try {
      if (window.localStorage.getItem("storybridge.last-joined-token") === token) {
        window.localStorage.removeItem("storybridge.last-joined-token");
      }
      window.localStorage.removeItem("storybridge.connection." + token);
      window.location.replace(new URL("story.html", window.location.href).href);
    } catch (error) {
      finishError = "Couldn't return to the code page. Check browser storage and try again.";
      finishReturnPending = true;
      showMessage("This adventure has ended.", finishError);
      $("join-form").classList.remove("hidden");
    }
  }

  function canFinishAdventure() {
    return Boolean(story && story.started && !story.ended_by_parent &&
      Number(story.chapter) >= window.StoryBridge.chapterCount(story) - 1);
  }

  async function updateFinishStatus(confirm) {
    if (!canFinishAdventure() || finishBusy) return;
    var sessionId = story.id;
    var requestConnection = connection;
    var version = ++finishVersion;
    var previousStatus = JSON.stringify(finishStatus);
    var previousError = finishError;
    if (confirm) {
      finishBusy = true;
      finishError = "";
      render();
    }
    try {
      var result = await client.rpc("child_finish_adventure", {
        p_token: token, p_connection: requestConnection, p_confirm: confirm
      });
      if (version !== finishVersion || connectionBlocked || requestConnection !== connection ||
          !story || story.id !== sessionId || !canFinishAdventure()) return;
      if (result.error) {
        if (connectionError(result.error)) return;
        throw result.error;
      }
      var data = result.data;
      if (!data || typeof data.player_finished !== "boolean" ||
          typeof data.completed_by_players !== "boolean" ||
          !Number.isInteger(data.finished_count) || !Number.isInteger(data.participant_count) ||
          data.finished_count < 0 || data.finished_count > data.participant_count ||
          data.participant_count !== Number(story.participant_count) ||
          (confirm && !data.player_finished)) {
        throw new Error("Invalid finish confirmation.");
      }
      finishStatus = data;
      finishError = "";
      if (data.completed_by_players) {
        returnToJoin();
        return;
      }
    } catch (error) {
      if (version === finishVersion && story && story.id === sessionId && canFinishAdventure()) {
        finishError = "Couldn't " + (confirm ? "save that you're finished" : "check who has finished") +
          ". Check your connection and try again.";
      }
    } finally {
      if (confirm) finishBusy = false;
      if (version === finishVersion && story && story.id === sessionId &&
          (confirm || previousStatus !== JSON.stringify(finishStatus) || previousError !== finishError)) render();
    }
  }

  function applyParticipantTurn(data) {
    if (!story || !Number.isSafeInteger(story.participant_slot)) return data;
    var previousTurnSlot = story.active_turn_slot;
    var previousTurnLabel = story.active_turn_label;
    data.participant_slot = story.participant_slot;
    data.participant_label = story.participant_label;
    data.active_turn_slot = window.StoryBridge.activeTurnSlot(data);
    data.active_turn_label = typeof data.active_turn_label === "string" ?
      data.active_turn_label :
      previousTurnSlot === data.active_turn_slot && typeof previousTurnLabel === "string" ?
      previousTurnLabel : "Player " + (data.active_turn_slot + 1);
    data.is_my_turn = data.participant_slot === data.active_turn_slot;
    return data;
  }

  function updateChoiceGuidance() {
    if (!story) return;
    $("child-choice-guidance").textContent = busy ?
      "Your next story moment and its illustration are being created. It may take a little while." :
      timerAtZeroSync ? "Checking the adventure timer..." :
      story.image_safety_paused ?
        "The image service's safety check rejected an illustration. The timer is paused. Ask your Game Master for help, then resume and try a different choice." :
      window.StoryBridge.choiceGateMessage(story);
    var canChoose = window.StoryBridge.canChoose(story);
    $("child-choice-area").querySelectorAll("button").forEach(function (button) {
      button.disabled = busy || timerAtZeroSync || !canChoose;
    });
  }

  function renderChallenge() {
    var section = $("child-challenge");
    var challenge = story.challenge;
    var visible = Boolean(story.started && !story.ended && challenge != null);
    section.classList.toggle("hidden", !visible);
    if (!visible) return;
    var options = $("child-challenge-options");
    options.replaceChildren();
    var isTeamwork = Boolean(visible && challenge && challenge.source === "teamwork" &&
      challenge.status === "ready" && typeof challenge.id === "string");
    $("teamwork-clue").classList.toggle("hidden", !isTeamwork);
    if (isTeamwork) {
      if (teamworkClueId !== challenge.id) {
        teamworkClueId = challenge.id;
        teamworkClueNumber = null;
        teamworkClueError = "";
        teamworkClueLoading = false;
      }
      $("teamwork-clue").textContent = teamworkClueError ||
        (teamworkClueNumber === null ? "Finding your private clue..." :
          "Clue " + (Number(story.participant_slot) + 1) + ": your private number is " +
          teamworkClueNumber + ". Share it with the other players.");
      if (teamworkClueNumber === null && !teamworkClueLoading && !teamworkClueError) loadTeamworkClue();
    }
    $("retry-teamwork-clue").classList.toggle("hidden", !isTeamwork || !teamworkClueError);
    if (challenge && challenge.status === "skipped") {
      $("child-challenge-question").textContent = "Your Game Master skipped this challenge.";
      $("child-challenge-status").textContent = "Continue the story when the choice is ready.";
      return;
    }
    if (challenge && (challenge.status === "pending" || challenge.status === "generating" || challenge.status === "failed")) {
      $("child-challenge-question").textContent = challenge.status === "failed" ?
        "This challenge couldn't be created." : "Your story challenge is being created...";
      $("child-challenge-status").textContent = challenge.status === "failed" || challengeGenerationErrorId === challenge.id ?
        "Ask your Game Master to generate a replacement or skip it. The timer is paused." :
        "The timer is paused while you wait.";
      return;
    }
    if (!challenge || typeof challenge.id !== "string" || typeof challenge.question !== "string" ||
        !Array.isArray(challenge.options) || challenge.options.length !== 3 ||
        challenge.options.some(function (option) { return typeof option !== "string"; })) {
      $("child-challenge-question").textContent = "This challenge couldn't be displayed.";
      $("child-challenge-status").textContent = "Ask your Game Master for help.";
      return;
    }
    if (challengeFeedbackId !== challenge.id) {
      challengeFeedback = "";
      challengeFeedbackId = challenge.id;
    }
    $("child-challenge-question").textContent = challenge.question;
    $("child-challenge-status").textContent = story.challenge_solved ?
      (story.choice_override ? "Challenge solved! Your Game Master unlocked the timer." :
        "Challenge solved! The story choice still follows the adventure timer.") :
      story.is_my_turn === false ?
        "It's " + (story.active_turn_label || "another player") + "'s turn to answer." :
        challengeBusy ? "Checking your answer..." :
          challengeFeedback || "Choose an answer. You can try again if needed.";
    challenge.options.forEach(function (option, index) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "child-choice";
      button.textContent = option;
      button.disabled = Boolean(busy || challengeBusy || timerAtZeroSync ||
        story.challenge_solved || story.is_my_turn === false);
      button.addEventListener("click", function () { answerChallenge(index); });
      options.appendChild(button);
    });
  }

  async function loadTeamworkClue() {
    if (!story || !story.challenge || story.challenge.source !== "teamwork" || teamworkClueLoading) return;
    var challengeId = story.challenge.id;
    var chapter = Number(story.chapter);
    var requestConnection = connection;
    teamworkClueLoading = true;
    teamworkClueError = "";
    try {
      var result = await client.rpc("child_get_teamwork_clue", {
        p_token: token, p_connection: requestConnection, p_chapter: chapter, p_challenge_id: challengeId
      });
      if (requestConnection !== connection || !story || !story.challenge ||
          story.challenge.id !== challengeId || Number(story.chapter) !== chapter) return;
      if (result.error) {
        if (connectionError(result.error)) return;
        throw result.error;
      }
      if (!result.data || result.data.challenge_id !== challengeId || Number(result.data.chapter) !== chapter ||
          !Number.isInteger(result.data.number) || result.data.number < 1 || result.data.number > 3) {
        throw new Error("Invalid clue response.");
      }
      teamworkClueNumber = result.data.number;
    } catch (error) {
      if (story && story.challenge && story.challenge.id === challengeId) {
        teamworkClueError = "Couldn't load your clue. Retry or ask your Game Master to skip the challenge.";
      }
    } finally {
      if (teamworkClueId === challengeId) {
        teamworkClueLoading = false;
        if (story && story.challenge && story.challenge.id === challengeId) renderChallenge();
      }
    }
  }

  async function answerChallenge(index) {
    if (!story || !story.started || story.ended || story.is_my_turn === false ||
        !window.StoryBridge.hasPendingChallenge(story) || busy || challengeBusy || timerAtZeroSync) return;
    var chapter = Number(story.chapter);
    var challengeId = story.challenge.id;
    if (typeof challengeId !== "string") return;
    var requestConnection = connection;
    challengeBusy = true;
    render();
    var result;
    try {
      result = await client.rpc("child_answer_challenge", {
        p_token: token,
        p_connection: requestConnection,
        p_chapter: chapter,
        p_challenge_id: challengeId,
        p_answer_index: index
      });
    } catch (error) {
      challengeBusy = false;
      render();
      window.StoryBridge.toast("Couldn't check your answer: " + error.message);
      return;
    }
    challengeBusy = false;
    if (connectionBlocked || requestConnection !== connection) return;
    if (result.error) {
      if (connectionError(result.error)) return;
      render();
      window.StoryBridge.toast("Couldn't check your answer: " + result.error.message);
      return;
    }
    if (!result.data || typeof result.data.correct !== "boolean" ||
        Number(result.data.chapter) !== chapter || result.data.challenge_id !== challengeId) {
      render();
      window.StoryBridge.toast("The server returned an invalid answer confirmation.");
      return;
    }
    if (!story || Number(story.chapter) !== chapter || !story.challenge || story.challenge.id !== challengeId) return;
    challengeFeedbackId = challengeId;
    if (result.data.correct) {
      story.challenge_solved = true;
      challengeWriteVersion += 1;
      challengeFeedback = "";
      if (!story.paused && !story.ended) startLocalTimer();
    } else {
      challengeFeedback = "Not quite. Try another answer.";
    }
    render();
  }

  function render() {
    if (!story || connectionBlocked) return;
    var adultAudience = story.audience === "adult";
    var count = window.StoryBridge.chapterCount(story);
    var chapter = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    var scene = window.StoryBridge.sceneForChapter(story, chapter);
    $("child-message").classList.add("hidden");
    $("child-story").classList.remove("hidden");
    document.body.classList.toggle("adult-audience", adultAudience);
    var characterPending = Boolean(story.character_setup && !story.started && !story.ended && !story.generated_story);
    document.body.classList.toggle("character-setup", characterPending);
    $("adventure-start").classList.toggle("hidden", Boolean(story.started || story.ended || characterPending));
    renderCharacterSetup();
    $("active-story-content").classList.toggle("hidden", Boolean(!story.started && !story.ended));
    var waitingForGroup = Number(story.participant_count) > 1 && !story.started && !story.ended;
    if (waitingForGroup) {
      $("start-title").textContent = story.participant_ready ?
        (adultAudience ? "You're ready." : "You're ready!") :
        (adultAudience ? "Ready when you are" : "Let's get everyone ready!");
      $("start-instructions").textContent = story.participant_ready ?
        "Your Game Master will start the shared adventure. Hang tight!" :
        "Mark yourself ready. Your Game Master will start the shared adventure.";
      $("child-start").textContent = adultAudience ?
        (story.participant_ready ? "Ready ✓" : "I'm Ready") :
        (story.participant_ready ? "✓  You're Ready!" : "✨  I'm Ready!  ✨");
      $("start-note").textContent = story.participant_ready ?
        "Waiting for the Game Master to start" : "Let the Game Master know you're ready";
    } else {
      $("start-title").textContent = adultAudience ? "Ready to begin?" : "Ready to step inside?";
      $("start-instructions").textContent = adultAudience ?
        "Your adventure is ready. Start the timer when your group is ready." :
        "Your story is waiting. Tap below to start the adventure timer and begin together.";
      $("child-start").textContent = adultAudience ? "Start the Adventure" : "✨  Start the Adventure  ✨";
      $("start-note").textContent = window.StoryBridge.hasPendingChallenge(story) ?
        "The timer starts after the challenge is solved or skipped" :
        adultAudience ? "The timer begins when you start" : "The timer begins when you tap";
    }
    $("child-start").disabled = Boolean(story.ended || busy || timerAtZeroSync ||
      (waitingForGroup && story.participant_ready));
    $("timer-display").textContent = window.StoryBridge.formatTime(story.remaining_seconds);
    $("timer-caption").textContent = story.ended ? "ended" : !story.started ? "to play" :
      story.remaining_seconds <= 0 ? "time's up" :
      story.paused ? "paused" : window.StoryBridge.hasPendingChallenge(story) ? "paused for challenge" : "left";
    $("timer-dot").style.background = story.paused || !story.started ||
      window.StoryBridge.hasPendingChallenge(story) ? "#d7ad55" : "#62a77b";
    $("chapter-count").textContent = "CHAPTER " + (chapter + 1) + " OF " + count;
    $("child-progress").style.width = ((chapter + 1) / count * 100) + "%";
    document.querySelector(".quest-progress .track").setAttribute("aria-valuenow", chapter + 1);
    document.querySelector(".quest-progress .track").setAttribute("aria-valuemax", count);
    window.StoryBridge.showChapterImage($("child-image"), story, chapter);
    $("child-scene-label").textContent = (adultAudience ? "◆  " : "🌙  ") + scene.place;
    $("child-emoji").textContent = scene.emoji;
    $("child-chapter-label").textContent = characterPending ? "GET READY" : window.StoryBridge.chapterName(story, chapter).toUpperCase();
    $("child-title").textContent = characterPending ? "Your adventure begins here" : window.StoryBridge.chapterTitle(story, chapter);
    $("child-narrative").textContent = window.StoryBridge.sceneText(story);
    $("child-activity").textContent = window.StoryBridge.chapterActivity(story);
    renderChallenge();
    maybeGenerateChallenge(story);
    var note = window.StoryBridge.discussionNote(story, chapter);
    $("player-discussion-note").textContent = note;
    $("player-discussion-notes").classList.toggle("hidden", !note.trim());
    $("activity-title").textContent = adultAudience ? "Discuss at the Table" : "Try This Together";
    $("read-aloud").textContent = adultAudience ? "🔊  Read aloud" : "🔊  Read to me";
    $("child-pause").textContent = story.ended ?
      (story.ended_by_parent ? "Ended by Game Master" : "✓  Complete") :
      story.paused ? (story.started ? "▶  Resume" : "▶  Start") :
      window.StoryBridge.hasPendingChallenge(story) ? "Ⅱ  Pause after challenge" : "Ⅱ  Pause";
    $("child-pause").disabled = Boolean(story.ended || story.remaining_seconds <= 0 || busy || timerAtZeroSync);
    $("child-choice-area").replaceChildren();
    $("ending-area").replaceChildren();
    if (canFinishAdventure()) {
      var finishCard = document.createElement("div");
      finishCard.className = "ending-card";
      var finishTitle = document.createElement("h2");
      finishTitle.textContent = adultAudience ? "The final chapter" : "What an adventure!";
      var finishText = document.createElement("p");
      finishText.setAttribute("role", "status");
      finishText.setAttribute("aria-live", "polite");
      finishText.textContent = finishError || (finishStatus && finishStatus.player_finished ?
        "You're finished. Waiting for the other players: " + finishStatus.finished_count + " of " +
          finishStatus.participant_count + " finished." :
        Number(story.participant_count) > 1 ?
          "When everyone is finished, you'll all return to the code page." :
          "Finish the adventure to return to the code page.");
      var finishButton = document.createElement("button");
      finishButton.type = "button";
      finishButton.className = "button button-primary finish-button";
      finishButton.textContent = finishReturnPending ? "Back to player codes" : finishBusy ? "Saving..." :
        finishStatus && finishStatus.player_finished ? "Waiting for everyone" : "Finish adventure";
      finishButton.disabled = !finishReturnPending && Boolean(finishBusy || (finishStatus && finishStatus.player_finished));
      finishButton.addEventListener("click", function () {
        if (finishReturnPending) returnToJoin();
        else updateFinishStatus(true);
      });
      finishCard.append(finishTitle, finishText, finishButton);
      $("ending-area").appendChild(finishCard);
      updateChoiceGuidance();
      return;
    }
    if (story.ended) {
      var ending = document.createElement("div");
      ending.className = "ending-card";
      var emoji = document.createElement("div");
      emoji.className = "ending-emoji";
      emoji.setAttribute("aria-hidden", "true");
      emoji.textContent = "🎉";
      var title = document.createElement("h2");
      title.textContent = story.ended_by_parent ? "Adventure ended" : "Quest complete!";
      var text = document.createElement("p");
      text.textContent = finishError || (story.ended_by_parent ?
        "Your Game Master ended this adventure. Ask them to start a new one when you're ready." :
        Number(story.participant_count) > 1 ?
          "You shaped the adventure together. What a journey you created." :
          "You shaped the adventure, " + story.hero + ". What a journey you created together.");
      var back = document.createElement("button");
      back.type = "button";
      back.className = "button button-primary finish-button";
      back.textContent = "Back to player codes";
      back.addEventListener("click", returnToJoin);
      ending.append(emoji, title, text, back);
      $("ending-area").appendChild(ending);
      updateChoiceGuidance();
      return;
    }
    if (chapter >= count - 1) {
      updateChoiceGuidance();
      return;
    }
    window.StoryBridge.chapterChoices(story).forEach(function (choice, index) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "child-choice";
      button.disabled = busy || timerAtZeroSync || !window.StoryBridge.canChoose(story);
      var icon = document.createElement("span");
      icon.className = "choice-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = index === 0 ? "✦" : "➜";
      var label = document.createElement("span");
      label.textContent = choice;
      button.append(icon, label);
      button.addEventListener("click", function () { choose(index); });
      $("child-choice-area").appendChild(button);
    });
    updateChoiceGuidance();
  }

  async function refresh() {
    if (document.hidden || !token || connectionBlocked) return false;
    var requestConnection = connection;
    var challengeVersion = challengeWriteVersion;
    var result = await client.rpc("get_child_adventure", { p_token: token, p_connection: requestConnection });
    if (connectionBlocked || requestConnection !== connection) return false;
    if (result.error) {
      if (connectionError(result.error)) return false;
      showMessage("This adventure link isn't available.", "Ask your Game Master to create a fresh private player link.");
      return false;
    }
    if (result.data) {
      var incoming = result.data;
      if (incoming.ended_by_parent || incoming.completed_by_players) {
        returnToJoin();
        return true;
      }
      maybeGenerateChallenge(incoming);
      if (story && challengeVersion !== challengeWriteVersion &&
          incoming.chapter === story.chapter && incoming.challenge && story.challenge &&
          incoming.challenge.id === story.challenge.id && story.challenge_solved) {
        incoming.challenge_solved = true;
      }
      if (!story) {
        story = incoming;
        render();
        if (!story.paused && !story.ended) startLocalTimer();
        else stopLocalTimer();
        if (canFinishAdventure()) await updateFinishStatus(false);
        return true;
      }

      var timerModeChanged = incoming.paused !== story.paused || incoming.started !== story.started;
      var challengeHoldChanged = window.StoryBridge.hasPendingChallenge(incoming) !==
        window.StoryBridge.hasPendingChallenge(story);
      var storyChanged = incoming.chapter !== story.chapter || incoming.ended !== story.ended ||
        incoming.ended_by_parent !== story.ended_by_parent ||
        incoming.completed_by_players !== story.completed_by_players ||
        incoming.choice_override !== story.choice_override ||
        incoming.participant_ready !== story.participant_ready ||
        incoming.character_setup !== story.character_setup ||
        incoming.characters_locked !== story.characters_locked ||
        incoming.image_safety_paused !== story.image_safety_paused ||
        incoming.chapter_count !== story.chapter_count ||
        incoming.audience !== story.audience ||
        incoming.is_my_turn !== story.is_my_turn ||
        incoming.active_turn_slot !== story.active_turn_slot ||
        incoming.hero !== story.hero || incoming.hero_gender !== story.hero_gender ||
        incoming.concept !== story.concept ||
        incoming.tone !== story.tone || incoming.last_choice_index !== story.last_choice_index ||
        incoming.challenge_solved !== story.challenge_solved ||
        JSON.stringify(incoming.challenge) !== JSON.stringify(story.challenge) ||
        JSON.stringify(incoming.discussion_notes) !== JSON.stringify(story.discussion_notes) ||
        JSON.stringify(incoming.generated_story) !== JSON.stringify(story.generated_story);
      if (timerModeChanged || storyChanged || !$("child-message").classList.contains("hidden") ||
          (incoming.paused && incoming.remaining_seconds !== story.remaining_seconds)) {
        var localRemaining = story.remaining_seconds;
        story = incoming;
        if (!timerModeChanged && !challengeHoldChanged && !incoming.paused && !incoming.ended) {
          story.remaining_seconds = Math.min(localRemaining, incoming.remaining_seconds);
        }
        render();
        if (!story.paused && !story.ended) startLocalTimer();
        else stopLocalTimer();
      }
      if (canFinishAdventure()) {
        await updateFinishStatus(false);
      } else if (finishStatus || finishError) {
        finishVersion += 1;
        finishStatus = null;
        finishError = "";
      }
      return true;
    }
    return false;
  }

  async function maybeGenerateChallenge(session) {
    var challenge = session && session.challenge;
    if (!challenge || session.ended || session.challenge_solved || session.is_my_turn === false ||
        challenge.source !== "ai" || typeof challenge.id !== "string") return;
    var lastAttempt = challengeAttempts.get(challenge.id);
    var expired = challenge.status === "generating" &&
      Date.now() - Date.parse(challenge.generation_started_at || "") >= 180000;
    if (!(challenge.status === "pending" && !lastAttempt) &&
        !(expired && (!lastAttempt || Date.now() - lastAttempt >= 180000))) return;
    challengeAttempts.set(challenge.id, Date.now());
    try {
      var result = await client.functions.invoke("story-ai", {
        body: {
          action: "generate_challenge", session_id: session.id, challenge_id: challenge.id,
          token: token, connection: connection
        }
      });
      if (result.error) throw result.error;
      if (!result.data || typeof result.data.claimed !== "boolean") {
        throw new Error("Invalid challenge confirmation.");
      }
      challengeGenerationErrorId = "";
      await refresh();
    } catch (error) {
      if (story && story.id === session.id && story.challenge && story.challenge.id === challenge.id) {
        challengeGenerationErrorId = challenge.id;
        renderChallenge();
      }
    }
  }

  function stopLocalTimer() {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  }

  function startLocalTimer() {
    stopLocalTimer();
    if (!story || !story.started || story.paused || story.ended ||
        window.StoryBridge.hasPendingChallenge(story)) return;
    timer = window.setInterval(function () {
      if (document.hidden) return;
      if (!story || story.paused || story.ended || window.StoryBridge.hasPendingChallenge(story)) {
        stopLocalTimer();
        return;
      }
      story.remaining_seconds = Math.max(0, story.remaining_seconds - 1);
      $("timer-display").textContent = window.StoryBridge.formatTime(story.remaining_seconds);
      if (story.remaining_seconds === 0) {
        stopLocalTimer();
        timerAtZeroSync = true;
        $("child-pause").disabled = true;
        updateChoiceGuidance();
        syncTimer(false).then(function () {
          timerAtZeroSync = false;
          render();
          if (story && !story.paused && !story.ended && timer === null) startLocalTimer();
        });
        return;
      }
      updateChoiceGuidance();
      if (Date.now() - lastSync >= 15000) syncTimer(story.paused);
    }, 1000);
  }

  async function syncTimer(paused, resumeImageSafety) {
    if (!story) return false;
    lastSync = Date.now();
    var result;
    var requestConnection = connection;
    var challengeVersion = challengeWriteVersion;
    try {
      result = resumeImageSafety ?
        await client.rpc("child_resume_image_safety_timer", { p_token: token, p_connection: requestConnection }) :
        await client.rpc("set_child_timer", {
          p_token: token,
          p_remaining_seconds: story.remaining_seconds,
          p_paused: paused,
          p_connection: requestConnection
        });
    } catch (error) {
      window.StoryBridge.toast("Couldn't sync the timer. Check your connection.");
      return false;
    }
    if (connectionBlocked || requestConnection !== connection) return false;
    if (result.error) {
      if (connectionError(result.error)) return false;
      window.StoryBridge.toast("Couldn't sync the timer. Check your connection.");
      return false;
    }
    else if (result.data) {
      if (story && challengeVersion !== challengeWriteVersion &&
          result.data.chapter === story.chapter && result.data.challenge && story.challenge &&
          result.data.challenge.id === story.challenge.id && story.challenge_solved) {
        result.data.challenge_solved = true;
      }
      story = applyParticipantTurn(result.data);
      render();
      if (!story.paused && !story.ended) startLocalTimer();
      else stopLocalTimer();
    }
    return Boolean(result.data);
  }

  async function toggleTimer() {
    if (!story || story.ended || busy || timerAtZeroSync) return;
    if (!story.started && Number(story.participant_count) > 1) {
      return markReady();
    }
    var previousStarted = story.started;
    var previousPaused = story.paused;
    var resumeImageSafety = previousPaused && story.image_safety_paused;
    busy = true;
    story.started = true;
    story.paused = !story.paused;
    render();
    var synced = await syncTimer(story.paused, resumeImageSafety);
    if (!synced && story && !story.ended) {
      story.started = previousStarted;
      story.paused = previousPaused;
    }
    busy = false;
    render();
    if (story && !story.paused && !story.ended) startLocalTimer();
    else stopLocalTimer();
  }

  async function markReady() {
    if (!story || story.started || story.ended || story.participant_ready || busy) return;
    busy = true;
    render();
    var result;
    var requestConnection = connection;
    try {
      result = await client.rpc("child_mark_ready", { p_token: token, p_connection: requestConnection });
    } catch (error) {
      busy = false;
      render();
      window.StoryBridge.toast("Couldn't send your ready signal: " + error.message);
      return;
    }
    if (connectionBlocked || requestConnection !== connection) {
      busy = false;
      return;
    }
    if (result.error) {
      if (connectionError(result.error)) {
        busy = false;
        return;
      }
      busy = false;
      render();
      window.StoryBridge.toast("Couldn't send your ready signal: " + result.error.message);
      return;
    }
    if (!result.data) {
      busy = false;
      render();
      window.StoryBridge.toast("Couldn't send your ready signal: the server returned no readiness status.");
      return;
    }
    story = applyParticipantTurn(result.data);
    busy = false;
    render();
  }

  async function choose(index) {
    if (busy || timerAtZeroSync || !window.StoryBridge.canChoose(story)) return;
    busy = true;
    var sessionId = story.id;
    var previousChapter = Number(story.chapter);
    render();
    var synced = await syncTimer(story.paused);
    if (!synced || !window.StoryBridge.canChoose(story)) {
      busy = false;
      render();
      window.StoryBridge.toast("This choice is not ready yet. Keep enjoying the story activity.");
      return;
    }
    var result;
    var requestError;
    var requestConnection = connection;
    try {
      result = await client.functions.invoke("story-ai", {
        body: { action: "advance", token: token, connection: requestConnection, choice_index: index,
          expected_chapter: previousChapter }
      });
    } catch (error) {
      requestError = error;
    }
    if (connectionBlocked || requestConnection !== connection) {
      busy = false;
      return;
    }
    if (requestError || !result || result.error) {
      var message = await window.StoryBridge.edgeErrorMessage(requestError || (result && result.error) ||
        new Error("The AI service returned no response."));
      var refreshed = false;
      try {
        refreshed = await refresh();
      } catch (refreshError) {
        refreshed = false;
      }
      if (!refreshed) message += " The latest adventure state couldn't be checked; check your connection before trying again.";
      busy = false;
      if (connectionBlocked || requestConnection !== connection || !story) return;
      render();
      if (story.id === sessionId && Number(story.chapter) > previousChapter) {
        window.StoryBridge.toast("The adventure has moved on to the next story moment.");
      } else {
        window.StoryBridge.toast(message + " Ask your Game Master for help if needed.");
      }
      return;
    }
    busy = false;
    story = applyParticipantTurn(result.data);
    render();
    window.StoryBridge.toast(story.ended ? "You reached the happy ending!" : "Lovely choice! The adventure continues…");
  }

  function readAloud() {
    if (!("speechSynthesis" in window)) {
      window.StoryBridge.toast("Read aloud isn't available in this browser.");
      return;
    }
    window.speechSynthesis.cancel();
    var activityLead = story && story.audience === "adult" ? "Discuss at the table: " : "Try this together: ";
    var text = $("child-narrative").textContent + " " + activityLead + $("child-activity").textContent;
    if (story && story.started && !story.ended && story.challenge &&
        typeof story.challenge.question === "string" && Array.isArray(story.challenge.options)) {
      text += " Chapter challenge: " + story.challenge.question + " Options: " + story.challenge.options.join(". ");
      if (story.challenge.source === "teamwork" && teamworkClueId === story.challenge.id && teamworkClueNumber !== null) {
        text += " Your private number is " + teamworkClueNumber + ".";
      }
    }
    var utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.9;
    utterance.pitch = 1.05;
    window.speechSynthesis.speak(utterance);
  }

  $("read-aloud").addEventListener("click", readAloud);
  $("player-character-form").addEventListener("submit", saveCharacter);
  $("retry-character").addEventListener("click", function () {
    characterError = "";
    loadCharacter();
  });
  $("retry-teamwork-clue").addEventListener("click", function () {
    teamworkClueError = "";
    renderChallenge();
  });
  $("child-start").addEventListener("click", toggleTimer);
  $("child-pause").addEventListener("click", toggleTimer);
  $("join-form").addEventListener("submit", async function (event) {
    event.preventDefault();
    var code = window.StoryBridge.normalizeJoinCode($("join-code").value);
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/.test(code)) {
      $("join-message").textContent = "Check your code and try again. It has 10 letters and numbers.";
      return;
    }
    $("join-submit").disabled = true;
    $("join-message").textContent = "Finding your adventure...";
    try {
      var result = await client.rpc("redeem_adventure_join_code", { p_code: code });
      if (result.error) throw result.error;
      if (!result.data || result.data.status === "invalid") {
        $("join-message").textContent = "This code isn't available. Check it or ask your Game Master for a new one.";
        return;
      }
      if (result.data.status === "busy") {
        $("join-message").textContent = "Too many join attempts. Please wait a minute and try again.";
        return;
      }
      if (result.data.status !== "ok") throw new Error("Invalid join response");
      var joinedToken = await window.StoryBridge.decryptJoinToken(code, result.data.encrypted_token, result.data.token_iv);
      window.localStorage.setItem("storybridge.last-joined-token", joinedToken);
      window.location.assign(new URL("story.html?token=" + encodeURIComponent(joinedToken), window.location.href).href);
    } catch (error) {
      $("join-message").textContent = "Couldn't finish joining. Check your connection and ask your Game Master for a new code if needed.";
    } finally {
      $("join-submit").disabled = false;
    }
  });
  $("resume-adventure").addEventListener("click", function () {
    try {
      var savedToken = window.localStorage.getItem("storybridge.last-joined-token") || "";
      if (!/^[a-f0-9]{64}$/.test(savedToken)) throw new Error("No saved adventure");
      window.location.assign(new URL("story.html?token=" + encodeURIComponent(savedToken), window.location.href).href);
    } catch (error) {
      $("join-message").textContent = "Couldn't open the saved adventure. Ask your Game Master for a new code.";
    }
  });
  $("retry-connection").addEventListener("click", function () {
    try {
      newConnection();
      connectionBlocked = false;
      $("retry-connection").classList.add("hidden");
      refresh().catch(function () {
        showMessage("Couldn't load your adventure.", "Check your internet connection and try again.");
      });
    } catch (error) {
      showMessage("Couldn't save this connection.", "Allow browser storage and try again.");
    }
  });

  try {
    client = window.StoryBridge.getClient();
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
      showMessage("Ready for an adventure?", "Ask your Game Master for your private player code.");
      $("join-form").classList.remove("hidden");
      var savedToken = window.localStorage.getItem("storybridge.last-joined-token") || "";
      $("resume-adventure").classList.toggle("hidden", !/^[a-f0-9]{64}$/.test(savedToken));
    } else {
      connection = window.localStorage.getItem("storybridge.connection." + token) || "";
      if (!/^[a-f0-9]{64}$/i.test(connection)) newConnection();
      refresh().catch(function () {
        showMessage("Couldn't load your adventure.", "Check your internet connection and ask your Game Master for help.");
      }).then(function () {
        if (poller === null && !connectionBlocked) {
          poller = window.setInterval(function () {
            refresh().catch(function () {
              showMessage("Couldn't refresh your adventure.", "Check your internet connection and try again.");
            });
          }, 3000);
        }
      });
    }
  } catch (error) {
    showMessage("The story isn't ready yet.", error.message);
  }
}());
