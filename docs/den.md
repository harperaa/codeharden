# The Den

The Den is a second way to use CodeDen, for people who would rather hand work over than steer it. You talk to your project's manager, and its factory works around that one conversation, full screen. Say what you want, and you see it become a piece of work, get built, get checked and ship.

It shows your **factory** projects, one at a time or [all of them at once](#one-project-or-all-of-them): the ones in **Software factory** or **Dark factory** mode (see [The software factory and the dark factory](software-factory.md)). Sessions you run yourself aren't drawn in it, but you can open them, and any other page of CodeDen, [without leaving it](#everything-opens-in-the-den). Both views show the same projects and the same conversations, and you can switch whenever you like.

Everything that moves in the Den is something that happened: an agent used a tool, a check passed, a change merged. When nothing happens, nothing moves.

## Open it

- Click **Den**, with the lamp, at the top of the sidebar.
- Press **Alt+Shift+D**. Press it again to go back.
- Search for "Den" in the command palette (**Ctrl/Cmd+K**).

The first time, a short example shows you how it works: you ask for something, answer a question, find the controls, stop the factory, start it again and look at another world. Whatever it is talking about lights up. The example is labelled, and nothing in it is real. Press **Esc** or **Skip the example** to leave it.

**No factory yet?** The Den offers to [build a small one with you](#build-a-small-factory-together), to start a new project in the conversation, or to set up one you have.

**To open CodeDen on the Den every time,** choose **The Den** under **Settings → General → First view**. A link to a page of the full app still opens that page.

## Talk to it

Just type. Your message goes to the project manager of the project on screen, the same one as in the full app, with the same history. Every project has its own manager and its own conversation, so nothing about one ever turns up in another.

- **Ask for a change:** "Add a wish list". The project manager files it as an issue, and the factory takes it on. What you asked for yourself gets the bigger moment when it ships.
- **Ask how things are:** "What are you working on?" or "Why did that one stop?".
- **Look closer:** point at a piece of work, tap it, or reach it with **Tab**, and it says what it is, which phase it is in (**Plan**, **Build**, **Review** or **Merge**) and what is happening to it.
- **See that it is working:** from the moment you send something until you have your answer, a small board of lamps right above the field shows what is being done, in words ("Reading vision.md", "Running npm test"), and for how long. While you aren't waiting for an answer, the same line says what the agents are on.
- **Read back:** scroll up for what was said earlier.

Links to pages of CodeDen [open in the Den](#everything-opens-in-the-den), and links to your own repositories open at once. Any other address in a reply is shown to you before it opens.

What it writes as a text of its own, such as a draft of your vision or a command to run, stands in a block with its title: **Show all** opens it, **Copy** takes it along.

If the project manager can't answer, the Den says why and what helps: its agent has reached a usage limit, is signed out, or lost its connection. A message you send while it is busy with something else waits its turn, and the line above the field says so.

## One project, or all of them

Move the pointer to an edge, and beside the stop and the cog stands what the Den shows. Press it for your projects, each with how it is right now, and pick one: the world, the conversation, the questions and the settings are then only about that one. Or type **switch to** and its name.

- **Each project is a room of its own.** You talk to its manager there, and what you were typing waits there when you go to another one.
- **Stop** and **go** are for the project on screen, and the Den says when others carry on. **Stop everything** stops all of them.
- **Your other projects** don't interrupt. When one of them has something for you, its name stands small and amber in the corner ("Draw needs you"). Press it to go there.
- **All factories** (or type **show all factories**) shows everything at once. There you talk to the orchestrator, who knows all your projects.
- **New project** (or type it) asks what you would like to build and what to call it. From then on you talk to its own project manager, who has your words: it asks what else it needs to know, writes the vision with you and switches the factory on, all in the same conversation. If you go somewhere else meanwhile, the project stands in the menu as **Being set up**. **Not now** takes you back before there is one.

Each browser remembers what it showed.

## The four worlds

The Den can look four ways. They show the same facts and do the same things, so pick the one you like. Each looks different for a software factory, where people are part of it, and a dark factory, where nobody has to be there.

| World | What you see | Something needs you | A change ships |
|---|---|---|---|
| **Lights out** (the first one you see) | A huge factory hall in the dark, lit only by the work itself, and by a few warm lamps where people are part of it. Work rolls down the line towards a great door, and a blue light stays under every block an agent is working on | It rolls back to you, under an amber lamp | The door opens, with its name in the light |
| **Exposure** | The day as one long photograph of the night sky. Every piece of work is a star that travels along its own arc: the further it is, the closer the work is to done | A star comes down to its question | The arc ends in a fixed star |
| **The sentence** | No picture, only one sentence that says what is happening right now. Press a part of it to read more | The question takes the page | Its title stands in green, then joins the count |
| **Strings** | An instrument with a string for every piece of work, plucked when its agent does something | A string turns amber and bends to its answers | It rings, green, and says what it was |

Change it with the cog, under **World**, or in **Settings → General → First view**. What you were typing comes along.

**Sound.** Lights out and Strings can be heard. Sound is off until you turn it on with the cog, once for both. Your browser remembers it, and stays silent on a later visit until your first click or key. Exposure and The sentence are silent.

**If a world can't run** in your browser (three of them need WebGL 2), the Den shows The sentence instead and tells you why. The cog says it too, with a way to try your world again. A browser whose graphics stopped twice in a row switches them off for a few minutes; reloading the page brings them back at once.

## When something needs you

Questions, approvals, pull requests to merge and work that got stuck come into the conversation, one at a time, with their answers. Whatever waits for you is amber, and nothing else is.

- **Pick an answer,** or type it. If the field says "Or in your own words", what you type is the answer. If the question is settled while you type, or another one takes its place, your words stay in the field and nothing is answered.
- **Ask something first.** When an agent asks, a sentence that ends in a question mark goes to your project manager. The reply stays until you have had time to read it, and longer when it asks you something. Then the open question comes back.
- **When your project manager asks,** it waits for exactly that, so whatever you type is the answer. For an approval, that means no, and what it should do instead.
- **Later** puts it off for half an hour when other things wait behind it.
- **Approvals** take the button or its exact words, never just "yes". You see exactly what would run, change or be reached, and last, in quotes, the reason that was given for it. What has no room in the conversation, such as a whole file, a plan or a pull request, opens in a window over the world, with its answers right below it. **Esc** closes it, and the question still waits.

**A factory that paused by itself,** after several failures for example, waits until you resume it. The Den says which one and why, with a link to its page, which opens in the Den. One that has used up its budget for the day goes on by itself tomorrow, and the Den says that too.

When one of **your own sessions** in the project asks something, the Den tells you, with a link that opens the session right there, so you can answer it.

In a dark factory, agents don't wait for you. They decide from your vision, and you find those decisions in the inbox and the daily digest. Some things still come to you, such as changes to protected areas.

## Everything opens in the Den

Nothing takes you out of the Den, except **Open full app**. A link in a reply, the vision and the project's page behind the cog, a session, a pull request: they all open in a window over the world, which carries on behind it. Links inside go on in the same window, and the arrow takes you back. Close it with **Esc**, the cross or a press beside it, and you are where you were.

A page has **Open full app** at the top too, if you would rather go on with it there.

## Stop and start

You can stop your factories at any moment:

1. Move the pointer near an edge of the screen (or tap an empty spot) and press the stop. In The sentence, that is the full stop at the end. Or just type **stop**. That always means your factories, also while an agent asks something and offers "Stop" as an answer; to give that answer, press it.
2. Choose how:
   - **Finish, then stop** starts nothing new and stops once the work in progress is done.
   - **Stop now** stops every agent at once. Work without a pull request goes back in the queue, and open pull requests stay open. If an agent can't be stopped, the Den says which one, with a link to it, and CodeDen keeps trying. Until it is gone nothing else starts on its work, and the Den doesn't say that everything has stopped.

This stops every factory the Den shows: all of them, or only [the one you chose](#one-project-or-all-of-them). Type **go**, or press the same control, to start again. That starts what the Den stopped, from any device. A factory you stopped in the full app, before or after, stays stopped until you start it there, and the Den says so. The same goes for the global kill switch. If you change your mind quickly, or on another device, the last thing you said counts. To stop just one, use its [kill switch](software-factory.md#the-kill-switch) on its page.

## Settings

The controls stay out of sight until you reach for them: move the pointer to an edge, tap an empty spot or press **Tab**. The **cog** then opens a panel beside the world:

- **World,** and the sound of worlds that have one.
- **Your factories.** While the Den shows all of them, choose whose settings you see; otherwise they are those of the factory on screen. For each: its mode, the daily budget, how many agents work at once, whether it merges by itself and, in a dark factory, whether it looks for work by itself. **All settings** has the rest. The mode is confirmed in its own window; the rest changes when you press **Save**, and what you haven't saved is still there when you open the panel again.
- **Vision,** and the project's page.
- The tutorial, and **Show the introduction again**.

**Open full app** is at the top of the panel.

**A new version of CodeDen** shows as a small **Update** in the top corner. Press it to see what is new and to install it. CodeDen restarts by itself, and your agents carry on.

Your choice of first view and world is kept on your CodeDen server, so your phone shows the same as your desk.

## Go back to the full app

Press **Alt+Shift+D**, or choose **Open full app** behind the cog. Your work carries on whichever view you are in, and also when you close both.

## Build a small factory together

If you have never run a factory, let the Den show you one with a real little app. Plan for 20 to 30 minutes; it depends on your agents. Choose **Show me with a small app** in the Den, or behind the cog.

Before you start, turn on **Settings → General → Factory app preview**: CodeHarden keeps it off by default, and the tutorial runs its app through it. While it is off, the tutorial stops with a message before it makes anything; turn it on and choose **Try again**.

First it tells you exactly what it will make, and nothing exists until you say yes:

- a small to-do app in a new folder on your computer,
- a private repository for it on your GitHub, only if you want one: it asks you about that separately,
- a software factory for that app, run by your own coding agents, which merges what passes review by itself. It names who builds and who reviews; **Choose the agents** lets you pick another agent or model for each job, for all your projects. The factory works with a budget of $5 or 10 million tokens a day, whichever comes first. After that it starts nothing new; finishing what is under way can cost up to about $3 more. The tokens are there for agents whose price CodeDen doesn't know.

If something is missing, such as Node.js, it helps you with that first.

**GitHub is recommended, not needed.** Once the app has its goals, the Den asks where to keep it:

- **On GitHub** you have a copy off this computer, the whole history in one place, and others can join in. The Den shows you exactly which repository it would create, and creates that one only when you say so. If you aren't signed in to GitHub, it helps you with that.
- **On this computer** the app, its issues and its pull requests stay in CodeDen, and what passes review merges into the app's own folder. This needs Git 2.38 or newer and no account.

The rest of the tutorial is the same either way, and you can connect GitHub later.

If your agent reaches its usage limit on the way, the Den says until when, and the tutorial goes on by itself after that. If you chose another agent for reviews and only that one is out, the agent that built the change reviews it.

Then you ask for one small change in your own words, such as "Make it green". You see it become an issue, get planned, built and reviewed, and merge. Then you look at it in your running app. Until here you have a software factory, which builds what you ask for. Next you switch it to a dark factory in the settings, or skip that part. A dark factory has a scout, which compares the app with its vision and finds something to improve by itself. You stop the factory and start it again, and see how to get to the full app and back.

At the end you decide what happens to it: keep it running, stop it, remove it from CodeDen, or set up a project of your own. The folder, and the repository if there is one, stay yours whatever you choose.

You can leave at any time (type "leave the tutorial", or use the cog) and carry on later where you were. Leaving doesn't stop the factory. Say **stop** if you want that too.

If something goes wrong, you can also choose **Start over**. You get a new app in a new folder. What was made before stays where it is, with its factory switched off.

## On a phone

The Den works on a phone over [your own network](remote-access.md): same conversation, same questions, same stop. Tap an empty spot for the controls. The tutorial works only on the computer CodeDen is on, where its app runs.

## Keyboard and screen readers

The message field has the keyboard when the Den opens. **Tab** goes through the work, the answers and the controls, which show themselves while they have the focus. For screen readers the conversation is read out as it arrives, and the work in progress is there as a list of plain sentences. If your system asks for less motion, changes fade instead of moving.
