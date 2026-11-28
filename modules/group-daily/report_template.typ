// Kirino ACG Magazine Group Daily Analysis Report (Typst 0.15)
// Inspired by SXP-Simon/astrbot_plugin_qq_group_daily_analysis (scrapbook + quality + titles + quotes + 24h chart)

#let data = json("data.json")

#set page(
  width: 900pt,
  height: auto,
  margin: (x: 34pt, y: 34pt),
  fill: rgb("#fdf8f3"),
)

#set text(
  font: ("WenQuanYi Micro Hei", "Noto Sans CJK SC", "DejaVu Sans"),
  size: 13pt,
  fill: rgb("#2d2a32"),
  lang: "zh",
)

#set par(leading: 0.68em, spacing: 0.6em)

// Palette (Kirino warm coral-orange + anime magazine paper)
#let c-primary = rgb("#e85d3f")
#let c-primary-soft = rgb("#fff0ea")
#let c-accent = rgb("#ff922b")
#let c-ink = rgb("#242029")
#let c-muted = rgb("#6d6675")
#let c-border = rgb("#eadfd6")
#let c-card = rgb("#ffffff")
#let dim-colors = (
  rgb("#ff6b6b"),
  rgb("#ff922b"),
  rgb("#4dabf7"),
  rgb("#51cf66"),
  rgb("#9775fa"),
  rgb("#f06595"),
)

#let section-card(badge, title, subtitle: none, body) = {
  block(
    width: 100%,
    fill: c-card,
    stroke: 1.2pt + c-border,
    radius: 14pt,
    inset: 20pt,
    breakable: false,
  )[
    #grid(
      columns: (auto, 1fr),
      gutter: 10pt,
      align: horizon,
      box(
        fill: c-primary,
        radius: 6pt,
        inset: (x: 9pt, y: 4pt),
      )[#text(fill: white, size: 11pt, weight: "bold")[#badge]],
      [
        #text(size: 17pt, weight: "bold", fill: c-ink)[#title]
        #if subtitle != none [
          #h(8pt)
          #text(size: 11.5pt, fill: c-muted)[#subtitle]
        ]
      ]
    )
    #v(10pt)
    #line(length: 100%, stroke: 0.8pt + rgb("#f1e8e0"))
    #v(12pt)
    #body
  ]
  v(16pt)
}

// ==================== 1. HEADER BANNER ====================
#block(
  width: 100%,
  radius: 16pt,
  fill: gradient.linear(rgb("#eb5e3d"), rgb("#f68c4d"), angle: 20deg),
  inset: (x: 26pt, y: 22pt),
)[
  #grid(
    columns: (1fr, auto),
    align: horizon,
    [
      #box(fill: white.transparentize(80%), radius: 20pt, inset: (x: 10pt, y: 3pt))[
        #text(fill: white, size: 10.5pt, weight: "bold")[KIRINO DAILY ANALYSIS · 群聊深度日报]
      ]
      #v(8pt)
      #text(fill: white, size: 26pt, weight: "bold")[#data.groupName]
      #v(4pt)
      #text(fill: rgb("#fff2eb"), size: 12.5pt)[
        统计日期：#data.date  ·  分析样本：#data.stats.totalMsgs 条有效发言  ·  由高坂桐乃整理编撰
      ]
    ],
    box(
      fill: white.transparentize(84%),
      radius: 12pt,
      inset: (x: 14pt, y: 10pt),
    )[
      #align(center)[
        #text(fill: white, size: 11pt)[今日活跃巅峰]
        #v(2pt)
        #text(fill: white, size: 22pt, weight: "bold")[#(data.stats.peakHour):00]
      ]
    ]
  )
]
#v(14pt)

// ==================== 2. 6-METRIC KPI STRIP ====================
#let kpi(label, val, sub, accent) = {
  let n = str(val).clusters().len()
  let val-size = if n > 6 { 12.5pt } else if n > 4 { 15.5pt } else { 20pt }
  block(
    width: 100%,
    fill: c-card,
    stroke: 1pt + c-border,
    radius: 12pt,
    inset: (x: 12pt, y: 11pt),
  )[
    #text(size: 10.5pt, fill: c-muted)[#label]
    #v(4pt)
    #box(height: 24pt, align(horizon)[#text(size: val-size, weight: "bold", fill: accent)[#val]])
    #v(2pt)
    #text(size: 10pt, fill: rgb("#938b9c"))[#sub]
  ]
}

#grid(
  columns: (1fr, 1fr, 1fr, 1fr, 1fr, 1fr),
  gutter: 10pt,
  kpi("总发言数", str(data.stats.totalMsgs), "有效群聊消息", c-primary),
  kpi("活跃群友", str(data.stats.activeUsers) + "人", "参与今日讨论", rgb("#228be6")),
  kpi("累计字数", str(data.stats.totalChars), "文字输出总量", rgb("#40c057")),
  kpi("图片表情", str(data.stats.mediaCount), "斗图与晒图", rgb("#fab005")),
  kpi("最爱发言", data.stats.topSpeakerName, str(data.stats.topSpeakerCount) + " 条夺冠", rgb("#be4bdb")),
  kpi("夜间水群", str(data.stats.nightPct) + "%", "23:00-05:00", rgb("#5c7cfa")),
)
#v(16pt)

// ==================== 3. 24-HOUR ACTIVITY CHART ====================
#let max-h = calc.max(1, ..data.hourly)
#section-card("CHART", "24 小时活跃度趋势", subtitle: "高峰时段已标红高亮")[
  #grid(
    columns: range(24).map(_ => 1fr),
    gutter: 4pt,
    align: bottom + center,
    ..data.hourly.enumerate().map(((h, cnt)) => {
      let bar-h = calc.max(3pt, (cnt / max-h) * 86pt)
      let is-peak = cnt == max-h and cnt > 0
      let col = if is-peak { c-primary } else if cnt > max-h * 0.55 { rgb("#ff922b") } else if cnt > 0 { rgb("#ffd0b5") } else { rgb("#f1e9e2") }
      stack(
        dir: ttb,
        spacing: 3pt,
        align(center)[
          #if cnt > 0 [
            #text(size: 8.5pt, fill: if is-peak { c-primary } else { c-muted }, weight: if is-peak { "bold" } else { "regular" })[#cnt]
          ] else [
            #hide[#text(size: 8.5pt)[0]]
          ]
        ],
        rect(width: 100%, height: bar-h, fill: col, radius: (top: 4pt)),
        align(center)[
          #if calc.rem(h, 2) == 0 [
            #text(size: 8.5pt, fill: if is-peak { c-primary } else { c-muted })[#str(h)]
          ] else [
            #hide[#text(size: 8.5pt)[0]]
          ]
        ]
      )
    })
  )
]

// ==================== 4. CHAT QUALITY MULTI-DIMENSIONAL ANALYSIS ====================
#if data.quality != none [
  #let q = data.quality
  #section-card("QUALITY", q.title, subtitle: q.subtitle)[
    // Multi-color stacked percentage bar (signature SXP-Simon style!)
    #if q.dimensions.len() > 0 [
      #block(width: 100%, height: 14pt, radius: 7pt, clip: true, fill: rgb("#f3ece6"))[
        #grid(
          columns: q.dimensions.map(x => calc.max(1, x.percentage) * 1fr),
          ..q.dimensions.enumerate().map(((i, x)) => rect(
            width: 100%,
            height: 14pt,
            fill: dim-colors.at(calc.rem(i, dim-colors.len())),
            stroke: none,
          ))
        )
      ]
      #v(12pt)
      #grid(
        columns: (1fr, 1fr),
        gutter: 10pt,
        ..q.dimensions.enumerate().map(((i, x)) => {
          let col = dim-colors.at(calc.rem(i, dim-colors.len()))
          block(
            width: 100%,
            fill: rgb("#fcf9f6"),
            stroke: (left: 3.5pt + col, rest: 0.8pt + rgb("#efe6de")),
            radius: 8pt,
            inset: 11pt,
          )[
            #grid(
              columns: (1fr, auto),
              align: horizon,
              text(size: 13pt, weight: "bold", fill: c-ink)[#x.name],
              box(fill: col.lighten(82%), radius: 10pt, inset: (x: 7pt, y: 2pt))[
                #text(size: 11pt, weight: "bold", fill: col.darken(15%))[#(x.percentage)%]
              ]
            )
            #v(5pt)
            #text(size: 11.5pt, fill: c-muted)[#x.comment]
          ]
        })
      )
      #v(12pt)
    ]
    #block(width: 100%, fill: c-primary-soft, radius: 8pt, inset: 12pt)[
      #text(weight: "bold", fill: c-primary)[总评：]
      #text(fill: c-ink)[#q.summary]
    ]
  ]
]

// ==================== 5. HOT TOPICS DEEP DIVE ====================
#if data.topics.len() > 0 [
  #section-card("TOPICS", "今日核心话题深度剖析", subtitle: "提炼最具讨论度的焦点事件")[
    #for (i, tp) in data.topics.enumerate() [
      #block(
        width: 100%,
        fill: rgb("#fdfbf8"),
        stroke: 0.9pt + rgb("#efe5dc"),
        radius: 10pt,
        inset: 13pt,
      )[
        #grid(
          columns: (auto, 1fr, auto),
          gutter: 8pt,
          align: horizon,
          box(fill: c-primary, radius: 12pt, inset: (x: 8pt, y: 2pt))[
            #text(fill: white, size: 11pt, weight: "bold")[\##(i + 1)]
          ],
          text(size: 14pt, weight: "bold", fill: c-ink)[#tp.title],
          if tp.contributors.len() > 0 [
            #box(fill: rgb("#f3ebe4"), radius: 8pt, inset: (x: 8pt, y: 3pt))[
              #text(size: 10.5pt, fill: c-muted)[参与：#tp.contributors.join("、")]
            ]
          ]
        )
        #v(7pt)
        #text(size: 12.2pt, fill: rgb("#423d48"))[#tp.detail]
      ]
      #if i < data.topics.len() - 1 { v(9pt) }
    ]
  ]
]

// ==================== 6. USER TITLES & MBTI PORTRAITS ====================
#if data.titles.len() > 0 [
  #section-card("TITLES", "群友专属称号与 MBTI 评定", subtitle: "基于发言频次、夜猫指数与语境综合授予")[
    #grid(
      columns: (1fr, 1fr),
      gutter: 12pt,
      ..data.titles.enumerate().map(((i, u)) => {
        let col = dim-colors.at(calc.rem(i, dim-colors.len()))
        block(
          width: 100%,
          fill: rgb("#fdfbf8"),
          stroke: 1pt + rgb("#ede3da"),
          radius: 12pt,
          inset: 13pt,
        )[
          #grid(
            columns: (48pt, 1fr),
            gutter: 11pt,
            align: top,
            if u.avatarFile != "" [
              #image(u.avatarFile, width: 48pt, height: 48pt)
            ] else [
              #circle(radius: 24pt, fill: col.lighten(70%))[
                #align(center + horizon)[#text(size: 18pt, weight: "bold", fill: col)[#u.name.clusters().at(0, default: "?")]]
              ]
            ],
            [
              #text(size: 13.5pt, weight: "bold", fill: c-ink)[#u.name]
              #v(4pt)
              #box(fill: col, radius: 6pt, inset: (x: 7pt, y: 2pt))[
                #text(size: 10.5pt, weight: "bold", fill: white)[#u.title]
              ]
              #h(5pt)
              #if u.mbti != "" [
                #box(fill: rgb("#2d2a32"), radius: 6pt, inset: (x: 6pt, y: 2pt))[
                  #text(size: 10pt, weight: "bold", fill: rgb("#ffd43b"))[#u.mbti]
                ]
              ]
              #v(5pt)
              #text(size: 10pt, fill: rgb("#8a8194"))[#u.metrics]
            ]
          )
          #v(8pt)
          #text(size: 11.5pt, fill: rgb("#4a4552"))[#u.reason]
        ]
      })
    )
  ]
]

// ==================== 7. GOLDEN QUOTES & WORDCLOUD ====================
#if data.quotes.len() > 0 [
  #section-card("QUOTES", "今日群聊圣经 · 金句大赏", subtitle: "值得永久刻进黑历史的发言")[
    #for (i, q) in data.quotes.enumerate() [
      #block(
        width: 100%,
        fill: rgb("#fff8f3"),
        stroke: (left: 4pt + c-accent, rest: 0.8pt + rgb("#f5e3d3")),
        radius: 8pt,
        inset: 13pt,
      )[
        #text(size: 14pt, weight: "bold", fill: c-ink)[“#(q.content)”]
        #v(6pt)
        #grid(
          columns: (auto, 1fr),
          gutter: 10pt,
          align: horizon,
          text(size: 11.5pt, weight: "bold", fill: c-primary)[—— #q.sender],
          text(size: 11pt, fill: c-muted)[#q.reason]
        )
      ]
      #if i < data.quotes.len() - 1 { v(8pt) }
    ]
  ]
]

#if data.wordcloudFile != "" [
  #section-card("CLOUD", "本群高频词云", subtitle: "今日讨论核心关键词分布")[
    #align(center)[
      #image(data.wordcloudFile, width: 100%)
    ]
  ]
]

// ==================== 8. KIRINO VERDICT FOOTER ====================
#block(
  width: 100%,
  fill: rgb("#26222e"),
  radius: 14pt,
  inset: (x: 22pt, y: 18pt),
)[
  #text(fill: rgb("#ffad73"), size: 13.5pt, weight: "bold")[⚡ 高坂桐乃的毒舌总评]
  #v(6pt)
  #text(fill: rgb("#f5f0ec"), size: 13pt)[#data.verdict]
  #v(10pt)
  #align(right)[
    #text(fill: rgb("#8a8296"), size: 9.5pt)[Generated by Kirino Group Daily v2.0 · Typst Magazine Engine · Qwen3-30B-A3B]
  ]
]
