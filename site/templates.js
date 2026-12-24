// Condensed examples based on the research planning and publication teams in examples/teams/.
export const templates = {
  study: {
    prompt: "Design a study to find out if offline reading helps commuters finish more articles.",
    goal: "Frame a research question, design a comparison and check for confounders.",
    example: [
      "Compare the share of saved articles finished during a commute with and without offline access.",
      "Invite commuters to try both modes in random order. Record finishes and time spent reading with consent.",
      "Longer trips could explain more completions. Compare trips of similar duration and match article lengths.",
      "Pilot offline reading on matched commutes. Alternate access in random order and compare completion rates within each reader. Before recruiting, define what counts as a finished article and agree on a privacy policy."
    ],
    outline: [
      "Separate the proposed change from the outcome. Identify who would experience it and how to observe it.",
      "Compare against current practice under the same conditions. Define the outcome before collecting data.",
      "Check whether participants selected their own group. That could bias the comparison.",
      "Draft a study protocol. Name the population, baseline and outcome. Review group assignment with a second reader before running a pilot."
    ]
  },
  paper: {
    prompt: "Outline a paper about how commuters read offline. We have interview notes but no usage logs.",
    goal: "Audit the evidence, outline a paper and check claims against the available material.",
    example: [
      "Interview notes can describe perceived barriers. They cannot establish how often readers finish articles.",
      "Organize the paper around reading routines, connectivity gaps and workarounds. Pair each theme with an anonymized excerpt.",
      "Check consent for quotations and include accounts that contradict the main themes.",
      "Write a qualitative paper about reading on the move. Start with interview methods, then present themes and counterexamples. Close with the limits of self-reports. Remove causal claims until usage evidence is available."
    ],
    outline: [
      "List the central claim and mark which sources would support or contradict it.",
      "Outline the question, methods, findings and limitations. Map each claim to a source before drafting.",
      "Flag claims without supporting material and check consent for any identifiable excerpts.",
      "Build a claim-to-evidence table first. Draft the methods section, then include only supported findings. Ask a reviewer to check the abstract against the evidence."
    ]
  }
};

export function registerActions(actions) {
  actions.register({
    name: "read_template",
    description: "Read the current Roppo team template and its goal.",
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute() {
      const menu = document.querySelector("#template");
      return { team: menu.selectedOptions[0].text, goal: templates[menu.value].goal };
    }
  });
}
