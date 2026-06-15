$(function () {
  const NDL_API_URL = "https://kokkai.ndl.go.jp/api/speech";
  const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
  const GROQ_MODEL = "llama-3.1-8b-instant";
  const MAX_RECORDS = 3; // 取得する発言件数
  const SPEECH_EXCERPT_LENGTH = 1000; // Groqに渡す発言本文の文字数上限（1件あたり）
  const SUMMARY_MAX_TOKENS = 700; // 要約の最大トークン数（入出力合計5000トークン以内に収める）
  const KEYWORD_MAX_TOKENS = 20; // 質問から検索キーワードを抽出する際の最大トークン数

  const $searchView = $("#search-view");
  const $resultView = $("#result-view");
  const $loading = $("#loading-overlay");
  const $message = $("#search-message");

  $("#search-form").on("submit", function (event) {
    event.preventDefault();

    const speaker = $("#speaker-input").val().trim();
    const question = $("#question-input").val().trim();

    if (!speaker || !question) {
      showMessage("国会議員名と質問を入力してください。");
      return;
    }

    runSearch(speaker, question);
  });

  $("#back-button").on("click", function () {
    $resultView.attr("hidden", true);
    $searchView.removeAttr("hidden");
    hideMessage();
  });

  async function runSearch(speaker, question) {
    hideMessage();
    $loading.removeAttr("hidden");

    try {
      const keyword = await extractKeyword(question);
      const records = await fetchLatestSpeeches(speaker, keyword);

      if (records.length === 0) {
        showMessage("該当する発言が見つかりませんでした。議員名や質問を変えて試してください。");
        return;
      }

      const summary = await summarizeSpeeches(records, keyword, question);
      renderResult(records, question, summary);

      $searchView.attr("hidden", true);
      $resultView.removeAttr("hidden");
    } catch (error) {
      console.error(error);
      showMessage("検索中にエラーが発生しました。しばらくしてから再度お試しください。");
    } finally {
      $loading.attr("hidden", true);
    }
  }

  // Groqの無料モデルで、質問文から国会会議録の検索に使うキーワードを抽出する
  async function extractKeyword(question) {
    const response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        temperature: 0,
        max_tokens: KEYWORD_MAX_TOKENS,
        messages: [
          {
            role: "system",
            content: "あなたは国会会議録検索システムの検索キーワード抽出アシスタントです。ユーザーの質問文から、発言を検索するために最も適した語句を1つだけ出力してください。記号・句読点・説明は付けず、語句のみを出力してください。"
          },
          {
            role: "user",
            content: question
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`Groq API error: ${response.status}`);
    }

    const data = await response.json();
    const keyword = data.choices[0].message.content
      .trim()
      .split("\n")[0]
      .replace(/[「」『』"'\s]/g, "");

    return keyword || question;
  }

  // 国会会議録検索システム検索用APIから、議員名・キーワードに一致する直近の発言を最大MAX_RECORDS件取得する
  async function fetchLatestSpeeches(speaker, keyword) {
    const params = new URLSearchParams({
      speaker: speaker,
      any: keyword,
      recordPacking: "json",
      maximumRecords: String(MAX_RECORDS)
    });

    const response = await fetch(`${NDL_API_URL}?${params.toString()}`);

    if (!response.ok) {
      throw new Error(`NDL API error: ${response.status}`);
    }

    const data = await response.json();

    return data.speechRecord || [];
  }

  // Groqの無料モデルで、複数件の発言内容をまとめて「結論→説明」形式に要約する
  async function summarizeSpeeches(records, keyword, question) {
    const sourcesText = records
      .map((record, index) => {
        const excerpt = record.speech.slice(0, SPEECH_EXCERPT_LENGTH);
        return `【発言${index + 1}】\n会議: ${record.nameOfHouse || ""} ${record.nameOfMeeting}（${record.date}）\n発言内容:\n${excerpt}`;
      })
      .join("\n\n");

    const response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        temperature: 0.3,
        max_tokens: SUMMARY_MAX_TOKENS,
        messages: [
          {
            role: "system",
            content: "あなたは国会答弁を分析するアシスタントです。ユーザーから「質問」が与えられます。複数の発言記録の中から質問に関連する内容を中心に、まず質問に対する結論を一文で示してください。結論の文頭には必ず「これまでの発言から判断すると、」と付け、過去の発言に基づく推測である旨を明示してください。続けて、発言ごとに分けず全体を1つのまとまった説明として敬体（です・ます調）で記述してください。全体で250字以内、文は必ず完結させてください。前置きや見出しは付けず、本文のみを出力してください。"
          },
          {
            role: "user",
            content: `発言者: ${records[0].speaker}\n質問: ${question}\n検索キーワード: ${keyword}\n\n${sourcesText}`
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`Groq API error: ${response.status}`);
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  }

  function renderResult(records, question, summary) {
    $("#result-speaker").text(records[0].speaker);
    $("#result-hashtag").text(`#${question}`);
    $("#summary-text").text(summary);

    const $sourceList = $("#source-list").empty();

    records.forEach((record) => {
      const $item = $("<a></a>")
        .addClass("source-box")
        .attr({
          href: record.speechURL,
          target: "_blank",
          rel: "noopener noreferrer"
        });

      $("<p></p>")
        .addClass("source-citation")
        .text(`${formatDate(record.date)}　${record.nameOfHouse || ""} ${record.nameOfMeeting}`)
        .appendTo($item);

      $("<p></p>")
        .addClass("source-excerpt")
        .text(truncate(record.speech, 40))
        .appendTo($item);

      $sourceList.append($item);
    });
  }

  function formatDate(isoDate) {
    const [year, month, day] = isoDate.split("-");
    return `${year}年${Number(month)}月${Number(day)}日`;
  }

  function truncate(text, length) {
    const compact = text.replace(/\s+/g, "");
    return compact.length > length ? `${compact.slice(0, length)}…` : compact;
  }

  function showMessage(text) {
    $message.text(text).removeAttr("hidden");
  }

  function hideMessage() {
    $message.attr("hidden", true);
  }
});
