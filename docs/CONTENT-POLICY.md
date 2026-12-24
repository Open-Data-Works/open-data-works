# Content policy

What Open Data Works publishes, what it will not, and how to ask for something to be removed.
One maintainer runs the project, so everything here is best effort.

## What we publish

Addresses and metadata, not other people's content: a government's website address, the address
of a page or document, dates, titles, and values read from public documents with the document
they came from. We link to documents and quote at most a short passage, only what is needed to show
what the record says, never whole documents ([`CRAWL-POLICY.md`](CRAWL-POLICY.md)). The site has no
comments, uploads, accounts or messaging, so no visitor can add content to it. Corrections arrive as GitHub issues or email and become checked
candidates ([`CONTRIBUTING.md`](../CONTRIBUTING.md)).

## What we will not publish or link to

- Child sexual abuse material, or any content that is illegal to host or link to.
- Pages that impersonate a government (a look-alike or hijacked site). A directory that sends
  residents to one does harm, so a link found to be one is withdrawn.
- Private individuals' personal details that we would have to go and collect. We gather no home
  addresses, phone numbers or email addresses of anyone.

## People named in public records

We show the public record as it was published, and label what we have not checked instead of hiding
it. Agenda items, motions, file numbers, document names and meeting names are the government's own
words, on the site and in every download. Some name people who are not officials, or give an address
or a phone number, because the public record does. We hide none of it on our own. The holders of sewage plant permits are
shown as EPA publishes them, and a few are private people.

Officials are named in their office: the site and the officials files list each person with office,
board and term, and the votes file names the members who cast recorded votes, as the government
published them.

Anyone can ask us to remove their name (below). We then replace it with "[name removed on request]"
wherever the site shows that item or meeting and in every file built after that. The list of these
requests is not public. Older builds stay until newer ones replace them (30 are kept), and a copy
someone downloaded, a Zenodo version already deposited, and the government's own record do not
change. We keep the government's links as they are: a name in a link's address (a file called after a
person) stays, and the document it opens still shows the name.

Files we keep in this code repository (the topic pages' data, evidence quotes, reports of our
checks) leave private people's names out, so a topic page can show "[name withheld]".

## Report something

- **To remove a link or value, or report a hijacked or impersonating site:** use a **Correction**
  issue, or email **contact@opendataworks.org** if it should not be public.
- **Illegal content found through a link:** email the contact address with the link and nothing
  else. Do not copy the content into an issue or an email. We will remove the link as soon as the
  maintainer reads it, and report it to the authority that handles that kind of material.
- **To have your name removed from an agenda item or meeting:** press **Report** in the Meetings
  section of that government's page and give the meeting date, the item and the name. Reports are
  read only by the people who review them and are never published. You can also
  [write to us](https://opendataworks.org/contact). Do not use a public issue.
- **To have your name removed from the Sewage plants section:** [write to
  us](https://opendataworks.org/contact) with the permit number. Or, on that card, press **Show details**,
  then **Report a wrong figure**, choose "Something is wrong" and write the permit number in the note. We
  replace the plant's and the holder's names with "[name removed on request]" on the page and in new downloads. The permit number and the link to EPA's record
  stay, as an agenda link does, and EPA's own page still shows the name. Our list holds the permit
  number, never the name. The file as EPA published it stays in our private archive, unchanged.
- **Your name as an official:** email the contact address. We take a person off the government's page
  and out of new officials files (the last 30 builds keep it until newer ones replace them). Recorded votes stay as the government published them: a vote is
  an act in office.
- **A site owner who wants us to stop fetching:** see [`CRAWL-POLICY.md`](CRAWL-POLICY.md).

## What happens next

The maintainer reads reports in order of harm: illegal content and private personal data first,
then wrong or hijacked links, then the rest. There is no service level. A removed link is kept as a
rejected candidate with the reason, so it does not come back.

## Limits

We check pages for signs they belong to the government named, not for everything they contain, and
sites change after we look. Report what you see.
