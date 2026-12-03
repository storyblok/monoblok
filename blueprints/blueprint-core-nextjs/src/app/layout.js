import './globals.css';

export const metadata = {
	title: 'Storyblok & Next.js',
};

export default function RootLayout({ children }) {
	const currentYear = new Date().getFullYear();
	return (
		<html lang="en">
			<body>
				{children}
				<footer>All rights reserved © {currentYear} </footer>
			</body>
		</html>
	);
}
