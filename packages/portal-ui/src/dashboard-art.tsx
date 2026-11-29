/** A notebook, bookmark and orbit drawn in the shared portal palette. */
export function DashboardArt() {
  return (
    <svg className="student-book-art" aria-hidden="true" focusable="false" viewBox="0 0 310 220">
      <circle className="student-art-halo" cx="165" cy="112" r="85" />
      <circle className="student-art-orbit" cx="165" cy="112" r="106" />
      <circle className="student-art-orbit-point" cx="63" cy="82" r="3.5" />
      <path className="student-art-glint" d="m260 34 4 10 9 4-9 4-4 10-4-10-9-4 9-4Z" />
      <path className="student-art-orbit" d="m70 165 3 7 7 3-7 3-3 7-3-7-7-3 7-3Z" />
      <g transform="rotate(-12 165 110)">
        <rect className="student-art-book-shadow" x="113" y="33" width="111" height="162" rx="6" />
        <rect className="student-art-book-edge" x="111" y="29" width="109" height="162" rx="5" />
        <rect className="student-art-paper" x="105" y="23" width="111" height="162" rx="5" />
        <path className="student-art-binding" d="M110 23h4v162h-4a5 5 0 0 1-5-5V28a5 5 0 0 1 5-5Z" />
        <path className="student-art-bookmark" d="M185 23h13v24l-6.5-4.5L185 47Z" />
        <g className="student-art-linework" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M135 86 161 74l27 12-27 12-26-12Zm9 5v12c10 6 21 6 33 0V91m11-5v14" />
          <path className="student-art-rule" d="M131 125h59m-59 7h49m-49 7h35" />
        </g>
        <path className="student-art-rule" fill="none" strokeWidth="1.7" d="M129 164h14" />
      </g>
      <g transform="rotate(4 220 173)">
        <rect className="student-art-tag" x="187" y="158" width="79" height="29" rx="8" />
        <circle className="student-art-halo" cx="203" cy="172" r="8" />
        <path className="student-art-linework" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="m200 172 2 2 4-4" />
        <path className="student-art-rule" strokeWidth="2" strokeLinecap="round" d="M218 170h33m-33 5h21" />
      </g>
    </svg>
  );
}
