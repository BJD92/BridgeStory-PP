(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var client = null;
  var token = new URLSearchParams(window.location.search).get("token") || "";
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
        previousTurnLabel : "Child " + (data.active_turn_slot + 1);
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
    var count = window.StoryBridge.chapterCount(story);
    var chapter = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    var scene = window.StoryBridge.sceneForChapter(story, chapter);
    $("child-message").classList.add("hidden");
    $("child-story").classList.remove("hidden");
    $("adventure-start").classList.toggle("hidden", Boolean(story.started || story.ended));
    $("active-story-content").classList.toggle("hidden", Boolean(!story.started && !story.ended));
    var waitingForGroup = Number(story.participant_count) > 1 && !story.started && !story.ended;
    if (waitingForGroup) {
      $("start-title").textContent = story.participant_ready ? "You're ready!" : "Let's get everyone ready!";
      $("start-instructions").textContent = story.participant_ready ?
        "Your grown-up will start the shared adventure. Hang tight!" :
        "Tap when you're ready. Your grown-up will start the shared adventure.";
      $("child-start").textContent = story.participant_ready ? "✓  You're Ready!" : "✨  I'm Ready!  ✨";
      $("start-note").textContent = story.participant_ready ?
        "Waiting for your grown-up to start" : "Tap to let your grown-up know you're ready";
    } else {
      $("start-title").textContent = "Ready to step inside?";
      $("start-instructions").textContent = "Your story is waiting. Tap below to start the adventure timer and begin together.";
      $("child-start").textContent = "✨  Start the Adventure  ✨";
      $("start-note").textContent = "The timer begins when you tap";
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
    $("child-scene-label").textContent = "🌙  " + scene.place;
    $("child-emoji").textContent = scene.emoji;
    $("child-chapter-label").textContent = window.StoryBridge.chapterName(story, chapter).toUpperCase();
    $("child-title").textContent = window.StoryBridge.chapterTitle(story, chapter);
    $("child-narrative").textContent = window.StoryBridge.sceneText(story);
    $("child-activity").textContent = window.StoryBridge.chapterActivity(story);
    $("child-pause").textContent = story.ended ?
      (story.ended_by_parent ? "Adventure ended" : "✓  Complete") :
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
        "Your grown-up ended this adventure. Ask them to start a new one when you're ready." :
        Number(story.participant_count) > 1 ?
          "You made the forest shine together! What a wonderful adventure you created." :
          "You made the forest shine, " + story.hero + ". What a wonderful adventure you created together.";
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
    if (document.hidden || !token) return;
    var result = await client.rpc("get_child_adventure", { p_token: token });
    if (result.error) {
      showMessage("This adventure link isn't available.", "Ask your grown-up to create a fresh private story link.");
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
        incoming.is_my_turn !== story.is_my_turn ||
        incoming.active_turn_slot !== story.active_turn_slot ||
        incoming.hero !== story.hero || incoming.hero_gender !== story.hero_gender ||
        incoming.concept !== story.concept ||
        incoming.tone !== story.tone || incoming.last_choice_index !== story.last_choice_index ||
        JSON.stringify(incoming.generated_story) !== JSON.stringify(story.generated_story);
      if (timerModeChanged || storyChanged || (incoming.paused && incoming.remaining_seconds !== story.remaining_seconds)) {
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
    try {
      result = await client.rpc("set_child_timer", {
        p_token: token,
        p_remaining_seconds: story.remaining_seconds,
        p_paused: paused
      });
    } catch (error) {
      window.StoryBridge.toast("Couldn't sync the timer. Check your connection.");
      return false;
    }
    if (result.error) {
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
    try {
      result = await client.rpc("child_mark_ready", { p_token: token });
    } catch (error) {
      busy = false;
      render();
      window.StoryBridge.toast("Couldn't send your ready signal: " + error.message);
      return;
    }
    if (result.error) {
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
    try {
      result = await client.functions.invoke("story-ai", {
        body: { action: "advance", token: token, choice_index: index }
      });
    } catch (error) {
      busy = false;
      window.StoryBridge.toast("The next story moment couldn't be created. Ask your grown-up to try again.");
      render();
      return;
    }
    busy = false;
    if (result.error) {
      window.StoryBridge.toast("The next story moment couldn't be created. Ask your grown-up to try again.");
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
    var utterance = new SpeechSynthesisUtterance($("child-narrative").textContent + " Try this together: " + $("child-activity").textContent);
    utterance.rate = 0.9;
    utterance.pitch = 1.05;
    window.speechSynthesis.speak(utterance);
  }

  $("read-aloud").addEventListener("click", readAloud);
  $("child-start").addEventListener("click", toggleTimer);
  $("child-pause").addEventListener("click", toggleTimer);

  try {
    client = window.StoryBridge.getClient();
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
      showMessage("Are You Ready for an Adventure??", "Ask your grown-up to share the private link for your adventure.");
    } else {
      refresh().catch(function () {
        showMessage("Couldn't load your adventure.", "Check your internet connection and ask your grown-up for help.");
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
