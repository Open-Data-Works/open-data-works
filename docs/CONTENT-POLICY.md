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
- Private individuals' personal details: home addresses, phone numbers, email addresses, or names
  of people who are not public officials. Officials are named in their office: the site and the
  officials files list each person with office, board and term, and the votes file names the members
  who cast recorded votes, as the government published them. Agenda titles can contain a name a government printed. A
  screen for private names in agenda titles is being built (pull request #8) and is not yet live.

## Report something

- **To remove a link or value, or report a hijacked or impersonating site:** use a **Correction**
  issue, or email **contact@opendataworks.org** if it should not be public.
- **Illegal content found through a link:** email the contact address with the link and nothing
  else. Do not copy the content into an issue or an email. We will remove the link as soon as the
  maintainer reads it, and report it to the authority that handles that kind of material.
- **Your name as an official:** email the contact address. We take a person off the government's page
  and out of new officials files (the last 30 builds keep it until newer ones replace them). Recorded votes stay as the government published them: a vote is
  an act in office.
- **A private person's name in our data:** say which row, without repeating the name in a public
  issue.
- **A site owner who wants us to stop fetching:** see [`CRAWL-POLICY.md`](CRAWL-POLICY.md).

## What happens next

The maintainer reads reports in order of harm: illegal content and private personal data first,
then wrong or hijacked links, then the rest. There is no service level. A removed link is kept as a
rejected candidate with the reason, so it does not come back.

## Limits

We check pages for signs they belong to the government named, not for everything they contain, and
sites change after we look. Report what you see.
