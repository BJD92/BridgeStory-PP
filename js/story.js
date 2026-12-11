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
  var timerAtZeroSync = false;

  function showMessage(title, message) {
    $("child-message").classList.remove("hidden");
    $("child-message").querySelector("h1").textContent = title;
    $("child-message").querySelector(".lead").textContent = message;
    $("child-story").classList.add("hidden");
  }

  function connectionError(error) {
    var message = error && error.message || "";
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
      window.StoryBridge.choiceGateMessage(story);
    var canChoose = window.StoryBridge.canChoose(story);
    $("child-choice-area").querySelectorAll("button").forEach(function (button) {
      button.disabled = busy || timerAtZeroSync || !canChoose;
    });
  }

  function render() {
    if (!story) return;
    var adultAudience = story.audience === "adult";
    var count = window.StoryBridge.chapterCount(story);
    var chapter = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    var scene = window.StoryBridge.sceneForChapter(story, chapter);
    $("child-message").classList.add("hidden");
    $("child-story").classList.remove("hidden");
    document.body.classList.toggle("adult-audience", adultAudience);
    $("adventure-start").classList.toggle("hidden", Boolean(story.started || story.ended));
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
      $("start-note").textContent = adultAudience ? "The timer begins when you start" : "The timer begins when you tap";
    }
    $("child-start").disabled = Boolean(story.ended || busy || timerAtZeroSync ||
      (waitingForGroup && story.participant_ready));
    $("timer-display").textContent = window.StoryBridge.formatTime(story.remaining_seconds);
    $("timer-caption").textContent = story.ended ? "ended" : story.started ? "left" : "to play";
    $("timer-dot").style.background = story.paused || !story.started ? "#d7ad55" : "#62a77b";
    $("chapter-count").textContent = "CHAPTER " + (chapter + 1) + " OF " + count;
    $("child-progress").style.width = ((chapter + 1) / count * 100) + "%";
    document.querySelector(".quest-progress .track").setAttribute("aria-valuenow", chapter + 1);
    document.querySelector(".quest-progress .track").setAttribute("aria-valuemax", count);
    window.StoryBridge.showChapterImage($("child-image"), story, chapter);
    $("child-scene-label").textContent = (adultAudience ? "◆  " : "🌙  ") + scene.place;
    $("child-emoji").textContent = scene.emoji;
    $("child-chapter-label").textContent = window.StoryBridge.chapterName(story, chapter).toUpperCase();
    $("child-title").textContent = window.StoryBridge.chapterTitle(story, chapter);
    $("child-narrative").textContent = window.StoryBridge.sceneText(story);
    $("child-activity").textContent = window.StoryBridge.chapterActivity(story);
    var note = window.StoryBridge.discussionNote(story, chapter);
    $("player-discussion-note").textContent = note;
    $("player-discussion-notes").classList.toggle("hidden", !note.trim());
    $("activity-title").textContent = adultAudience ? "Discuss at the Table" : "Try This Together";
    $("read-aloud").textContent = adultAudience ? "🔊  Read aloud" : "🔊  Read to me";
    $("child-pause").textContent = story.ended ?
      (story.ended_by_parent ? "Ended by Game Master" : "✓  Complete") :
      story.paused ? (story.started ? "▶  Resume" : "▶  Start") : "Ⅱ  Pause";
    $("child-pause").disabled = Boolean(story.ended || busy || timerAtZeroSync);
    $("child-choice-area").replaceChildren();
    $("ending-area").replaceChildren();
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
      text.textContent = story.ended_by_parent ?
        "Your Game Master ended this adventure. Ask them to start a new one when you're ready." :
        Number(story.participant_count) > 1 ?
          "You shaped the adventure together. What a journey you created." :
          "You shaped the adventure, " + story.hero + ". What a journey you created together.";
      ending.append(emoji, title, text);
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
    if (document.hidden || !token || connectionBlocked) return;
    var requestConnection = connection;
    var result = await client.rpc("get_child_adventure", { p_token: token, p_connection: requestConnection });
    if (connectionBlocked || requestConnection !== connection) return;
    if (result.error) {
      if (connectionError(result.error)) return;
      showMessage("This adventure link isn't available.", "Ask your Game Master to create a fresh private player link.");
      return;
    }
    if (result.data) {
      var incoming = result.data;
      if (!story) {
        story = incoming;
        render();
        if (!story.paused && !story.ended) startLocalTimer();
        else stopLocalTimer();
        return;
      }

      var timerModeChanged = incoming.paused !== story.paused || incoming.started !== story.started;
      var storyChanged = incoming.chapter !== story.chapter || incoming.ended !== story.ended ||
        incoming.ended_by_parent !== story.ended_by_parent ||
        incoming.choice_override !== story.choice_override ||
        incoming.participant_ready !== story.participant_ready ||
        incoming.chapter_count !== story.chapter_count ||
        incoming.audience !== story.audience ||
        incoming.is_my_turn !== story.is_my_turn ||
        incoming.active_turn_slot !== story.active_turn_slot ||
        incoming.hero !== story.hero || incoming.hero_gender !== story.hero_gender ||
        incoming.concept !== story.concept ||
        incoming.tone !== story.tone || incoming.last_choice_index !== story.last_choice_index ||
        JSON.stringify(incoming.discussion_notes) !== JSON.stringify(story.discussion_notes) ||
        JSON.stringify(incoming.generated_story) !== JSON.stringify(story.generated_story);
      if (timerModeChanged || storyChanged || !$("child-message").classList.contains("hidden") ||
          (incoming.paused && incoming.remaining_seconds !== story.remaining_seconds)) {
        var localRemaining = story.remaining_seconds;
        story = incoming;
        if (!timerModeChanged && !incoming.paused && !incoming.ended) {
          story.remaining_seconds = Math.min(localRemaining, incoming.remaining_seconds);
        }
        render();
        if (!story.paused && !story.ended) startLocalTimer();
        else stopLocalTimer();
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
    timer = window.setInterval(function () {
      if (document.hidden) return;
      if (!story || story.paused || story.ended) {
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

  async function syncTimer(paused) {
    if (!story) return false;
    lastSync = Date.now();
    var result;
    var requestConnection = connection;
    try {
      result = await client.rpc("set_child_timer", {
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
    busy = true;
    story.started = true;
    story.paused = !story.paused;
    render();
    var synced = await syncTimer(story.paused);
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
    render();
    var synced = await syncTimer(story.paused);
    if (!synced || !window.StoryBridge.canChoose(story)) {
      busy = false;
      render();
      window.StoryBridge.toast("This choice is not ready yet. Keep enjoying the story activity.");
      return;
    }
    var result;
    var requestConnection = connection;
    try {
      result = await client.functions.invoke("story-ai", {
        body: { action: "advance", token: token, connection: requestConnection, choice_index: index }
      });
    } catch (error) {
      busy = false;
      window.StoryBridge.toast("The next story moment couldn't be created. Ask your Game Master to try again.");
      render();
      return;
    }
    busy = false;
    if (connectionBlocked || requestConnection !== connection) return;
    if (result.error) {
      window.StoryBridge.toast("The next story moment couldn't be created. Ask your Game Master to try again.");
      render();
      return;
    }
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
    var utterance = new SpeechSynthesisUtterance($("child-narrative").textContent + " " + activityLead + $("child-activity").textContent);
    utterance.rate = 0.9;
    utterance.pitch = 1.05;
    window.speechSynthesis.speak(utterance);
  }

  $("read-aloud").addEventListener("click", readAloud);
  $("child-start").addEventListener("click", toggleTimer);
  $("child-pause").addEventListener("click", toggleTimer);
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
      showMessage("Ready for an adventure?", "Ask your Game Master to share your private player link.");
    } else {
      connection = window.localStorage.getItem("storybridge.connection." + token) || "";
      if (!/^[a-f0-9]{64}$/i.test(connection)) newConnection();
      refresh().catch(function () {
        showMessage("Couldn't load your adventure.", "Check your internet connection and ask your Game Master for help.");
      }).then(function () {
        if (poller === null) {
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
