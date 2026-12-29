// Kirino Weekly · 里世界八卦特刊 / 辣妹手账拼贴印象卡 (Typst 0.15 Retina Edition)
#let d = json("data.json")

#set page(
  width: 680pt,
  height: auto,
  margin: 22pt,
  fill: rgb("#fff4f0"),
)

#set text(
  font: ("WenQuanYi Micro Hei", "Noto Sans CJK SC", "DejaVu Sans"),
  size: 12pt,
  fill: rgb("#261f29"),
  lang: "zh",
)

#let c-primary = rgb(d.accentHex)
#let c-hot = rgb("#ff5733")
#let c-pink = rgb("#e64980")
#let c-gold = rgb("#f59f00")
#let c-purple = rgb("#7048e8")
#let c-cyan = rgb("#1098ad")
#let c-dark = rgb("#211b24")
#let c-muted = rgb("#726675")

#let delta-str = if d.dailyDelta > 0 { "（今日 +" + str(d.dailyDelta) + "）" } else if d.dailyDelta < 0 { "（今日 " + str(d.dailyDelta) + "）" } else { "" }
#let headline = if d.title != "" { "本期头版：" + d.title } else { "本期观察：" + d.name }

#block(
  width: 100%,
  fill: rgb("#fffdfb"),
  stroke: 2.2pt + c-dark,
  radius: 10pt,
  clip: true,
)[
  // 杂志八卦周刊刊头
  #block(
    width: 100%,
    fill: c-dark,
    inset: (x: 20pt, y: 13pt),
  )[
    #grid(
      columns: (1fr, auto),
      gutter: 12pt,
      align: horizon,
      [
        #text(fill: rgb("#ffd43b"), size: 10pt, weight: "bold", tracking: 1.5pt)[KIRINO WEEKLY · 里世界八卦特刊]
        #v(3pt)
        #text(fill: white, size: 21pt, weight: "bold")[#headline]
      ],
      box(
        fill: c-primary,
        stroke: 1.6pt + white,
        radius: 26pt,
        inset: (x: 13pt, y: 8pt),
      )[
        #align(center)[
          #text(fill: rgb("#fff3bf"), size: 8.5pt, weight: "bold")[#d.metricLabel]
          #v(1pt)
          #text(fill: white, size: 19pt, weight: "bold")[#d.score]
        ]
      ]
    )
  ]

  // 黄色爆款副标题条
  #block(
    width: 100%,
    fill: rgb("#ffe066"),
    stroke: (bottom: 1.6pt + c-dark),
    inset: (x: 20pt, y: 6.5pt),
  )[
    #grid(
      columns: (1fr, auto),
      gutter: 8pt,
      align: horizon,
      text(size: 10pt, weight: "bold", fill: c-dark)[独家曝光：#d.name（#d.tierLabel）#delta-str · 活跃 #d.days 天 / 共鸣 #d.otakuHits 次],
      if d.valuation != "" [
        #box(fill: c-dark, radius: 4pt, inset: (x: 8pt, y: 2.5pt))[
          #text(size: 9.5pt, weight: "bold", fill: rgb("#ffe066"))[估值：#d.valuation]
        ]
      ] else [
        #box(fill: c-dark, radius: 4pt, inset: (x: 8pt, y: 2.5pt))[
          #text(size: 9.5pt, weight: "bold", fill: rgb("#ffe066"))[#d.scopeLabel]
        ]
      ]
    )
  ]

  // 主体手账拼贴区
  #block(width: 100%, inset: 18pt)[
    // 近期加减轻提示条（如有）
    #if d.recentChanges.len() > 0 [
      #block(
        width: 100%,
        fill: rgb("#faf4ef"),
        stroke: 0.9pt + rgb("#ebd9cc"),
        radius: 6pt,
        inset: (x: 10pt, y: 5pt),
      )[
        #text(size: 9.5pt, fill: c-muted)[近期动向：#d.recentChanges.join("  ·  ")]
      ]
      #v(11pt)
    ]

    // 上排：左头像贴纸 + 标签 + 成分拆解；右诊断便利贴 + 原话挂墙
    #grid(
      columns: (1fr, 1.12fr),
      gutter: 14pt,
      align: top,
      [
        #grid(
          columns: (60pt, 1fr),
          gutter: 10pt,
          align: horizon,
          if (d.avatarFile != "") {
            box(stroke: 2.2pt + c-dark, radius: 30pt, clip: true)[
              #image(d.avatarFile, width: 56pt, height: 56pt)
            ]
          } else {
            circle(radius: 28pt, fill: c-pink, stroke: 2.2pt + c-dark)[
              #align(center + horizon)[#text(fill: white, size: 21pt, weight: "bold")[#d.name.clusters().at(0, default: "?")]]
            ]
          },
          [
            #text(size: 9.5pt, weight: "bold", fill: c-pink)[★ 辣妹私密贴纸]
            #v(4pt)
            #for tag in d.tags [
              #box(
                fill: rgb("#fff0f6"),
                stroke: 1pt + c-pink,
                radius: 12pt,
                inset: (x: 7pt, y: 2.5pt),
              )[#text(size: 9.5pt, weight: "bold", fill: c-pink)[\##tag]]
              #v(3pt)
            ]
          ]
        )
        #if d.formula.len() > 0 [
          #v(10pt)
          #block(
            width: 100%,
            fill: rgb("#fff9db"),
            stroke: 1.2pt + c-dark,
            radius: 7pt,
            inset: 10pt,
          )[
            #text(size: 10pt, weight: "bold", fill: c-dark)[★ 成分拆解配方]
            #v(6pt)
            #let cols = (c-hot, c-gold, c-purple)
            #block(width: 100%, height: 9pt, radius: 4.5pt, stroke: 1pt + c-dark, clip: true)[
              #stack(
                dir: ltr,
                ..d.formula.enumerate().map(((i, item)) => rect(
                  width: item.pct * 1%,
                  height: 9pt,
                  fill: cols.at(calc.rem(i, cols.len())),
                ))
              )
            ]
            #v(6pt)
            #for (i, item) in d.formula.enumerate() [
              #let fc = cols.at(calc.rem(i, cols.len()))
              #grid(
                columns: (1fr, auto),
                text(size: 9.5pt, fill: c-dark)[#text(fill: fc, weight: "bold")[●] #item.label],
                text(size: 9.5pt, weight: "bold", fill: fc)[#(item.pct)%],
              )
              #v(2pt)
            ]
          ]
        ]
      ],
      [
        #if d.diagnosis != "" or d.prescription != "" [
          #block(
            width: 100%,
            fill: rgb("#fff0f6"),
            stroke: 1.4pt + c-dark,
            radius: 8pt,
            inset: 12pt,
          )[
            #grid(
              columns: (1fr, auto),
              align: horizon,
              text(size: 10pt, weight: "bold", fill: c-pink)[✎ 桐乃手写诊断便利贴],
              box(fill: c-pink, radius: 3pt, inset: (x: 6pt, y: 1.8pt))[
                #text(size: 8.5pt, weight: "bold", fill: white)[#d.stamp]
              ]
            )
            #if d.diagnosis != "" [
              #v(6pt)
              #text(size: 13pt, weight: "bold", fill: c-dark)[确诊：#d.diagnosis]
            ]
            #if d.prescription != "" [
              #v(5pt)
              #text(size: 10.5pt, fill: rgb("#4a3b47"))[处方：#d.prescription]
            ]
          ]
        ]
        #if d.quote != "" [
          #v(10pt)
          #block(
            width: 100%,
            fill: c-dark,
            radius: 8pt,
            inset: (x: 12pt, y: 9pt),
          )[
            #text(size: 9pt, weight: "bold", fill: rgb("#ffe066"))[★ 本期社死原话挂墙]
            #v(3pt)
            #text(size: 11.5pt, style: "italic", fill: white)[「#d.quote」]
          ]
        ]
      ]
    )

    #v(14pt)

    // 底部：三张彩色撕纸留言便签（桐乃 / 黑猫 / 绫濑）
    #text(size: 10.5pt, weight: "bold", fill: c-dark)[▼ 秘密笔记本接龙吐槽（绝不准偷看！）]
    #v(8pt)
    #block(
      width: 100%,
      fill: rgb("#fff4e6"),
      stroke: 1.4pt + c-dark,
      radius: 8pt,
      inset: (x: 14pt, y: 10pt),
    )[
      #text(size: 10pt, weight: "bold", fill: c-hot)[★ 高坂桐乃（主笔）]
      #v(3pt)
      #text(size: 12.5pt, fill: c-dark)[“#d.verdict”]
    ]

    #if d.kuroneko != "" or d.ayase != "" [
      #v(8pt)
      #grid(
        columns: if d.kuroneko != "" and d.ayase != "" { (1fr, 1fr) } else { (1fr,) },
        gutter: 10pt,
        ..if d.kuroneko != "" {
          (block(
            width: 100%,
            fill: rgb("#f3f0ff"),
            stroke: 1.3pt + c-purple,
            radius: 8pt,
            inset: (x: 12pt, y: 9pt),
          )[
            #text(size: 9.5pt, weight: "bold", fill: c-purple)[☾ 黑猫 · 五更琉璃]
            #v(3pt)
            #text(size: 10.5pt, fill: rgb("#2b1e40"))[“#d.kuroneko”]
          ],)
        } else { () },
        ..if d.ayase != "" {
          (block(
            width: 100%,
            fill: rgb("#e3fafc"),
            stroke: 1.3pt + c-cyan,
            radius: 8pt,
            inset: (x: 12pt, y: 9pt),
          )[
            #text(size: 9.5pt, weight: "bold", fill: c-cyan)[✿ 新垣绫濑]
            #v(3pt)
            #text(size: 10.5pt, fill: rgb("#163238"))[“#d.ayase”]
          ],)
        } else { () },
      )
    ]

    #v(8pt)
    #align(right)[
      #text(size: 9pt, fill: c-muted)[#(if d.updatedDate != "" { "特刊出刊日：" + d.updatedDate } else { "尚未首次点评" }) · 绝不准得意忘形哦]
    ]
  ]
]
