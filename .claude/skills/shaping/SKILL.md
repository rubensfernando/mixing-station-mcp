---
name: shaping
description: Shape an idea or problem into a GitHub Issue that another engineer or coding agent can pick up without this conversation. Use when the user asks to shape, scope, or write up new work, or to refine an existing Shape.
---

# Shaping

A **Shape** frames the problem and its boundaries, not the implementation choreography. The GitHub Issue is the single durable home of the Shape: the decisions, the open questions, and the reasoning all live there, and the implementer keeps room for local technical decisions.

## Ground rules

- Talk to the user in their language. Write everything that goes to GitHub (titles, bodies, comments, child Issues) in American English, keeping the pt-BR section headings below verbatim.
- Run every GitHub operation through the `gh` CLI.
- Issues in this repository are **public**. Leave out local paths, machine configuration, credentials, and personal data.
- Shaping produces Issues only. Implementation code, research notes, and planning documents stay out of the repository; what you learn goes into the Issue.
- Mark uncertainty as uncertainty. A guess written as a fact is the worst defect a Shape can have.

## Format

Each Shape has these sections, with these headings:

- `## Problema`: what happens today, who is affected, and why it is worth changing.
- `## Apetite`: the appetite itself lives in the label, so the body holds only justification or nuance worth recording. Leave the body empty when the label says it all.
  - `appetite::small`: up to 2 days of work.
  - `appetite::medium`: up to 1 week.
  - `appetite::large`: up to 2 weeks, the maximum. Anything bigger is split into several Shapes or declined.
- `## Solução`: the rough shape of the solution, with enough direction to constrain the work. Name classes, functions, files, or steps only when the detail is itself a required constraint. When the Shape builds on others, say so first: `Builds on #N.`
- `## Armadilhas`: known traps, dangerous assumptions, and complexity to avoid.
- `## Fora de escopo`: what this Shape explicitly leaves out, pointing to the Issue that covers it when there is one.
- `## Questões em aberto`: real uncertainty that could change the Shape. Write `None.` when there is none.
- `## Definição de pronto`: observable outcomes, from the user's or the system's point of view. An artifact belongs here only when producing it is the outcome itself.

Every Shape carries the `shape` label and exactly one `appetite::*` label.

## Workflow

1. **Find the canonical Issue.** Use the Issue the user gives you. Otherwise create one in this repository. Check `gh issue list --label shape --state all` first, so you extend an existing Shape instead of duplicating it.
2. **Understand the problem.** Start from the user's context. Read the code, `AGENTS.md`, and the related Shapes when they bear on current behavior, constraints, or feasibility.
3. **Expose uncertainty.** Separate a clear question with an unknown answer, which goes in `Questões em aberto`, from an area still too vague to phrase as a question, which stays visibly unresolved. Open a child Issue only when resolving a question needs its own owner, substantial investigation, or blocks the Shape. Implementation is not split into child Issues by default.
4. **Grill the Shape.** Attack it before proposing it is ready, scaling the attack to the appetite: a quick pass for small, the full attack for large.
   - `Definição de pronto`: could an implementation satisfy every outcome and still miss the point? Is every outcome observable?
   - `Apetite`: what is the plausible path where the cost triples?
   - `Armadilhas`: what would stop the implementer on day one?
   - Invented specificity: which statement sounds precise but is a guess?

   Resolve findings you can safely default yourself, and fold them into the Shape. For a finding that needs a human decision, ask with concrete options, your recommended one first, and keep a free-form answer available. Ask one question at a time, starting with the finding that most affects the Shape, and fold each answer into the Shape before the next question: earlier answers often dissolve later ones. Every decision ends up in the Issue, never only in the conversation.
5. **Test readiness.** The Shape is ready when it survived the grill and the problem is understandable, the appetite is explicit, the solution gives meaningful direction, the important boundaries are known, open questions do not block implementation, and the definition of done is observable. Implementation details can stay unknown.
