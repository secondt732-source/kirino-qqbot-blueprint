// Kirino Bond & Impression Card (Typst 0.15 Retina Edition)
#let d = json("data.json")

#set page(
  width: 680pt,
  height: auto,
  margin: 24pt,
  fill: rgb("#fdf7f2"),
)

#set text(
  font: ("WenQuanYi Micro Hei", "Noto Sans CJK SC", "DejaVu Sans"),
  size: 13pt,
  fill: rgb("#28232d"),
  lang: "zh",
)

#let c-primary = rgb(d.accentHex)
#let c-muted = rgb("#6f6878")
#let c-border = rgb("#eadfd6")

#block(
  width: 100%,
  fill: white,
  stroke: 1.4pt + c-border,
  radius: 18pt,
  clip: true,
)[
  // Header gradient strip
  #block(
    width: 100%,
    fill: gradient.linear(c-primary, c-primary.lighten(22%), angle: 18deg),
    inset: (x: 24pt, y: 18pt),
  )[
    #grid(
      columns: (72pt, 1fr, auto),
      gutter: 16pt,
      align: horizon,
      if (d.avatarFile != "") {
        box(stroke: 2.5pt + white, radius: 36pt, clip: true)[
          #image(d.avatarFile, width: 68pt, height: 68pt)
        ]
      } else {
        circle(radius: 34pt, fill: white.transparentize(78%), stroke: 2pt + white)[
          #align(center + horizon)[#text(size: 26pt, weight: "bold", fill: white)[#d.name.clusters().at(0, default: "?")]]
        ]
      },
      [
        #box(fill: white.transparentize(80%), radius: 12pt, inset: (x: 9pt, y: 2.5pt))[
          #text(fill: white, size: 10pt, weight: "bold")[KIRINO SECRET NOTE · 桐乃私密印象卡]
        ]
        #v(5pt)
        #text(fill: white, size: 22pt, weight: "bold")[#d.name]
        #v(3pt)
        #text(fill: rgb("#fff3ec"), size: 11.5pt)[关系档位：#d.tierLabel  ·  #d.scopeLabel]
      ],
      box(
        fill: white.transparentize(82%),
        radius: 14pt,
        inset: (x: 14pt, y: 10pt),
      )[
        #align(center)[
          #text(fill: white, size: 10pt)[#d.metricLabel]
          #v(2pt)
          #text(fill: white, size: 26pt, weight: "bold")[#d.score]
        ]
      ]
    )
  ]

  // Body
  #block(width: 100%, inset: 22pt)[
    // Unified Progress Bar (好感度 for owner / 友谊力 for others)
    #let delta-str = if d.dailyDelta > 0 { "（今日 +" + str(d.dailyDelta) + "）" } else if d.dailyDelta < 0 { "（今日 " + str(d.dailyDelta) + "）" } else { "" }
    #grid(
      columns: (1fr, auto),
      align: horizon,
      text(size: 11.5pt, weight: "bold", fill: c-muted)[#(d.metricLabel)进度 #text(fill: c-primary)[#delta-str]],
      text(size: 11.5pt, weight: "bold", fill: c-primary)[#(d.score) / 100],
    )
    #v(6pt)
    #block(width: 100%, height: 11pt, radius: 5.5pt, fill: rgb("#f3eae2"), clip: true)[
      #rect(width: calc.max(4%, d.score * 1%), height: 11pt, fill: gradient.linear(c-primary, rgb("#ff922b")), radius: 5.5pt)
    ]
    #if d.recentChanges.len() > 0 [
      #v(10pt)
      #block(
        width: 100%,
        fill: rgb("#faf6f2"),
        stroke: 0.8pt + rgb("#efe4da"),
        radius: 8pt,
        inset: (x: 11pt, y: 7pt),
      )[
        #text(size: 10pt, fill: c-muted)[近期加减：#d.recentChanges.join("  ·  ")]
      ]
    ]
    #v(14pt)

    // 3 Mini Stats
    #let stat-box(lbl, val) = block(
      width: 100%,
      fill: rgb("#fcf8f4"),
      stroke: 0.9pt + rgb("#efe4da"),
      radius: 10pt,
      inset: (x: 12pt, y: 9pt),
    )[
      #text(size: 10pt, fill: c-muted)[#lbl]
      #v(3pt)
      #text(size: 16pt, weight: "bold", fill: rgb("#28232d"))[#val]
    ]
    #grid(
      columns: (1fr, 1fr, 1fr),
      gutter: 10pt,
      stat-box("累计互动消息", str(d.msgs) + " 条"),
      stat-box("相伴活跃天数", str(d.days) + " 天"),
      stat-box("二次元同频度", str(d.otakuHits) + " 次共鸣"),
    )
    #v(16pt)

    // Impression Tags
    #text(size: 12pt, weight: "bold", fill: c-muted)[桐乃悄悄贴的印象标签]
    #v(7pt)
    #for tag in d.tags [
      #box(
        fill: c-primary.lighten(86%),
        stroke: 0.8pt + c-primary.lighten(55%),
        radius: 14pt,
        inset: (x: 11pt, y: 4.5pt),
      )[#text(size: 11.5pt, weight: "bold", fill: c-primary.darken(15%))[\##tag]]
      #h(7pt)
    ]

    // Ingredient Formula (群友成分配方)
    #if d.formula.len() > 0 [
      #v(14pt)
      #let f-colors = (c-primary, rgb("#f59f00"), rgb("#7950f2"))
      #text(size: 12pt, weight: "bold", fill: c-muted)[桐乃鉴定 · 成分配方]
      #v(7pt)
      #block(width: 100%, height: 10pt, radius: 5pt, fill: rgb("#f3eae2"), clip: true)[
        #stack(
          dir: ltr,
          ..d.formula.enumerate().map(((i, item)) => rect(
            width: item.pct * 1%,
            height: 10pt,
            fill: f-colors.at(calc.rem(i, f-colors.len())),
          ))
        )
      ]
      #v(7pt)
      #for (i, item) in d.formula.enumerate() [
        #let fc = f-colors.at(calc.rem(i, f-colors.len()))
        #box(
          fill: fc.lighten(88%),
          stroke: 0.7pt + fc.lighten(60%),
          radius: 10pt,
          inset: (x: 9pt, y: 3.5pt),
        )[#text(size: 10.5pt, weight: "bold", fill: fc.darken(18%))[#(item.pct)% #(item.label)]]
        #h(6pt)
      ]
    ]
    #v(16pt)

    // Kirino Secret Verdict Note
    #block(
      width: 100%,
      fill: rgb("#272330"),
      radius: 12pt,
      inset: (x: 18pt, y: 15pt),
    )[
      #text(fill: rgb("#ffad73"), size: 12pt, weight: "bold")[✎ 高坂桐乃的私密评价]
      #if d.quote != "" [
        #v(8pt)
        #block(
          width: 100%,
          fill: rgb("#342e40"),
          stroke: (left: 2.5pt + rgb("#ffad73")),
          radius: (right: 6pt),
          inset: (x: 11pt, y: 7pt),
        )[
          #text(fill: rgb("#cfc5dc"), size: 10pt, weight: "bold")[小本本原话挂墙：]
          #text(fill: rgb("#f6ecdf"), size: 11pt, style: "italic")[「#(d.quote)」]
        ]
      ]
      #v(8pt)
      #text(fill: rgb("#f7f2ee"), size: 13.5pt)[“#(d.verdict)”]
      #v(8pt)
      #align(right)[
        #text(fill: rgb("#8f879c"), size: 9.5pt)[#(if d.updatedDate != "" { "点评更新于 " + d.updatedDate } else { "尚未首次点评" }) · 绝不准得意忘形哦]
      ]
    ]
  ]
]
